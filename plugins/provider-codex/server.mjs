/** @param {import('@zana-ai/zcc-plugin-sdk').ZccPluginApi} zcc */
export default function plugin(zcc) {
  zcc.settings.define({
    memoryEnabled: {
      type: 'boolean',
      label: 'Memory',
      description: 'Let Codex read and write memories between sessions.',
      default: true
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
      type: 'boolean',
      label: 'Disable subagents',
      description: 'Prevent Codex from launching collab / sub-agent workers.',
      default: false
    }
  });
  zcc.agents.experimental_registerProvider({
    id: "codex",
    ...{
      "experimental_nativeSkillRoots": {
        "user": [
          ".codex/skills",
          ".agents/skills"
        ],
        "project": [
          ".codex/skills",
          {
            "path": ".agents/skills",
            "ancestors": true
          }
        ]
      },
      "experimental_resolvesNativeRoots": true
    },
    usage: (hostId) => zcc.host.experimental_client().call('providerUsage', {}, {hostId, timeoutMs:30000}),
    displayName: 'Codex',
    icon: './icons/codex.svg',
    capabilities: {
      supportsServiceTier: true,
      supportsNativeUserQuestion: true,
      fork: 'checkpoint',
      supportsManualCompaction: true,
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsWorkflows: false,
      permissionModes: ['accept-edits', 'auto', 'full'],
      reasoningLevels: ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
    },
    models: { scope: 'host' },
    composerActions: ['plan', 'goal'],
    deriveProviderOptions(context) {
      const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
      return {
        ...(context.settings.experimentalDeferredTools === true ? { experimentalDeferredTools: true } : {}),
        ...(context.settings.experimentalReadMode === "Adaptive reads" ? { experimentalAdaptiveReads: true } : {}),
        ...(context.settings.experimentalReadMode === "Direct tools and snapshots" ? { experimentalCodeMode: true } : {}),
        ...(context.settings.experimentalReadMode === "Direct tools and programs" ? { experimentalToolPrograms: true } : {}),
        ...(context.settings.experimentalReadMode === "Programs only for supported reads"
          ? { experimentalToolPrograms: true, experimentalProgramsOnly: true }
          : {}),
        memoryEnabled: flag(context.settings.memoryEnabled, true),
        providerSubagentsEnabled: !flag(context.settings.subagentsDisabled, false)
      };
    }
  });
}
