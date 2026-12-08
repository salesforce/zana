import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG } from "@zana-ai/zcc-domain/thread-runtime";
import { createProviderForId } from "./provider-registry.js";
import type { HostDaemonAcpLaunchSpec } from "@zana-ai/zcc-host-daemon-contract";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const dynamicAcpLaunchSpec: HostDaemonAcpLaunchSpec = {
  displayName: "Custom ACP",
  command: "custom-agent",
  args: ["serve"],
  env: { CUSTOM_AGENT_TOKEN: "token" },
  cwd: "/agent-home",
  modelCli: {
    listArgs: ["models", "list"],
    selectFlag: "--model",
    primaryModels: ["model-a"],
  },
};

/** What the server sends for any acp-* id: the ACP plugin's artifact plus the
 * shared ACP tier capabilities. */
const ACP_BRIDGE_LAUNCH: AgentRuntimeBridgeLaunch = {
  pluginId: "provider-fixture",
  dataDir: "/data/plugins/provider-fixture/bridge-data",
  source: {
    kind: "artifact",
    digest: "e".repeat(64),
    artifactPath: "/data/provider-bridges/acp.mjs",
  },
  capabilities: {
    supportsServiceTier: true,
    permissionModes: ["accept-edits", "full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "tip",
  },
};

/** What the server sends for Pi: the bridge inside the daemon's own bundle,
 * plus Pi's declared capabilities. */
const PI_BRIDGE_LAUNCH: AgentRuntimeBridgeLaunch = {
  pluginId: "provider-fixture",
  dataDir: "/data/plugins/provider-fixture/bridge-data",
  source: { kind: "daemon-bundled", id: "pi" },
  capabilities: {
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "checkpoint",
  },
};

/**
 * A bridge is never spawned directly any more: the runtime runs the bootstrap
 * and passes it the bridge module plus the plugin scope it must hand the
 * bridge. Assert that shape once, so each test states only what differs.
 */
function expectBridgeSpawn(
  provider: { process: { args: string[] } },
  expected: { module: string | RegExp; bundleDir?: string },
): void {
  const args = provider.process.args;
  expect(args.slice(-2)).toEqual([
    "provider-fixture",
    "/data/plugins/provider-fixture/bridge-data",
  ]);
  const moduleArg = args.at(-3) ?? "";
  if (typeof expected.module === "string") {
    expect(moduleArg).toBe(expected.module);
  } else {
    expect(moduleArg).toMatch(expected.module);
  }
  const workerArgs = args.slice(0, -3);
  if (expected.bundleDir === undefined) {
    expect(workerArgs.slice(0, 3)).toEqual([
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
    ]);
    expect(workerArgs.at(-1)).toMatch(/bridge-worker-entry\.ts$/u);
  } else {
    expect(workerArgs).toEqual([
      `${expected.bundleDir}/zcc-provider-bridge-worker.mjs`,
    ]);
  }
}

describe("provider registry", () => {
  it("carries declaration-owned ACP command, dialect and model options to health and discovery", () => {
    const providerOptions = {
      acpLaunchSpec: { ...dynamicAcpLaunchSpec },
      acpDialect: "generic",
      parameterizedModelPicker: false,
      primaryModels: ["custom-model"],
    };
    const provider = createProviderForId("acp-cursor", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: { ...ACP_BRIDGE_LAUNCH, providerOptions },
    });
    for (const type of ["provider/health", "model/list"] as const) {
      expect(provider.buildCommandPlan({ type, cwd: "/project" })).toMatchObject({
        params: { providerOptions },
      });
    }
  });

  it("keeps an explicit per-command launch spec above the declaration and default", () => {
    const explicit = { ...dynamicAcpLaunchSpec, command: "/explicit/agent" };
    const provider = createProviderForId("acp-opencode", {
      additionalWorkspaceWriteRoots: [],
      acpLaunchSpec: explicit,
      bridgeLaunch: { ...ACP_BRIDGE_LAUNCH, providerOptions: { acpLaunchSpec: { ...dynamicAcpLaunchSpec } } },
    });
    expect(provider.buildCommandPlan({ type: "provider/health" })).toMatchObject({
      params: { providerOptions: { acpLaunchSpec: explicit } },
    });
  });

  it("carries environment write roots to the acp bridge via provider options", () => {
    const provider = createProviderForId("acp-cursor", {
      additionalWorkspaceWriteRoots: ["/extra-root"],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            additionalWorkspaceWriteRoots: ["/extra-root"],
          },
        },
      },
    });
  });

  it("passes the configured bridge bundle directory to bundled providers", () => {
    const piProvider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeBundleDir: "/tmp",
      bridgeLaunch: PI_BRIDGE_LAUNCH,
    });

    expectBridgeSpawn(piProvider, {
      module: "/tmp/zcc-pi-bridge.mjs",
      bundleDir: "/tmp",
    });
  });

  it("passes the configured bridge node runtime to bundled providers", () => {
    const bridgeNodeEnv = { ELECTRON_RUN_AS_NODE: "1" };
    const piProvider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: PI_BRIDGE_LAUNCH,
      bridgeNodeEnv,
      bridgeNodeExecutablePath: "/Applications/bb.app/Contents/MacOS/bb",
    });
    const acpProvider = createProviderForId("acp-cursor", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      bridgeNodeEnv,
      bridgeNodeExecutablePath: "/Applications/bb.app/Contents/MacOS/bb",
    });

    expect(piProvider.process.command).toBe(
      "/Applications/bb.app/Contents/MacOS/bb",
    );
    expect(piProvider.process.env).toEqual(bridgeNodeEnv);
    expect(acpProvider.process.command).toBe(
      "/Applications/bb.app/Contents/MacOS/bb",
    );
    expect(acpProvider.process.env).toEqual(bridgeNodeEnv);
  });

  it("creates pi provider with expected process config", () => {
    const provider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: PI_BRIDGE_LAUNCH,
    });
    expect(provider.id).toBe("pi");
    expect(provider.process.command).toBe("node");
    expectBridgeSpawn(provider, {
      module: /plugins\/provider-pi\/src\/bridge\/bridge\.ts$/u,
    });
    expect(existsSync(provider.process.args.at(-3) ?? "")).toBe(true);
  });

  it("passes the requested workspace to Pi model listing", () => {
    const provider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: PI_BRIDGE_LAUNCH,
    });

    expect(
      provider.buildCommandPlan({
        type: "model/list",
        cwd: "/tmp/project",
      }),
    ).toEqual({
      kind: "request",
      method: "model/list",
      params: { cwd: "/tmp/project" },
    });
  });

  it("runs every acp id on the acp plugin's verified artifact", () => {
    // Only Cursor and OpenCode are plugin-declared ACP providers; known
    // and custom ACP agents are resolved from launch specs at request time and
    // never registered. Claude Code and Codex use dedicated plugin bridges.
    for (const providerId of ["acp-cursor", "acp-opencode", "acp-custom"]) {
      const provider = createProviderForId(providerId, {
        additionalWorkspaceWriteRoots: [],
        acpLaunchSpec: dynamicAcpLaunchSpec,
        bridgeLaunch: ACP_BRIDGE_LAUNCH,
      });
      expect(provider.id).toBe(providerId);
      expectBridgeSpawn(provider, {
        module: "/data/provider-bridges/acp.mjs",
      });
      // The declared "tip" ladder projects onto fork-yes / rewind-no.
      expect(provider.capabilities).toMatchObject({
        supportsServiceTier: true,
        supportsFork: true,
        supportsSessionRewind: false,
        permissionModes: ["accept-edits", "full"],
      });
    }
  });

  it("carries the built-in cursor launch spec to the acp bridge", () => {
    // The server resolves launch specs only for configured and known ACP
    // agents; zcc's own cursor provider has none, so the registry's built-in
    // table is the only thing that tells the bridge what to spawn — and it has
    // to survive the move onto the generic artifact route.
    const provider = createProviderForId("acp-cursor", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            acpLaunchSpec: {
              displayName: "Cursor",
              command: "cursor-agent",
              args: ["acp"],
            },
            acpDialect: "cursor",
            parameterizedModelPicker: true,
            primaryModels: [
              "default",
              "grok-4.6",
              "gpt-5.6-sol",
              "claude-opus-5",
              "claude-fable-5",
              "composer-2.5",
            ],
            reasoningProbePriorityModelIds: ["grok-4.6", "grok-4.5"],
          },
        },
      },
    });
    const spec = (
      plan as {
        params: {
          options: {
            providerOptions: { acpLaunchSpec: Record<string, unknown> };
          };
        };
      }
    ).params.options.providerOptions.acpLaunchSpec;
    expect(spec).not.toHaveProperty("modelCli");
  });

  it("carries the built-in OpenCode launch spec to the acp bridge", () => {
    const provider = createProviderForId("acp-opencode", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            acpLaunchSpec: {
              displayName: "OpenCode",
              command: "opencode",
              args: ["acp"],
              env: {},
            },
          },
        },
      },
    });
    const spec = (
      plan as {
        params: {
          options: {
            providerOptions: { acpLaunchSpec: Record<string, unknown> };
          };
        };
      }
    ).params.options.providerOptions.acpLaunchSpec;
    expect(spec).not.toHaveProperty("modelCli");
  });

  it("does not pack an ACP launch spec for dedicated Claude Code", () => {
    const provider = createProviderForId("claude-code", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    const providerOptions = (
      plan as {
        params: {
          options: {
            providerOptions?: { acpLaunchSpec?: Record<string, unknown> };
          };
        };
      }
    ).params.options.providerOptions;
    expect(providerOptions?.acpLaunchSpec).toBeUndefined();
  });

  it("does not pack an ACP launch spec for dedicated Codex", () => {
    const provider = createProviderForId("codex", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    const providerOptions = (
      plan as {
        params: {
          options: {
            providerOptions?: { acpLaunchSpec?: Record<string, unknown> };
          };
        };
      }
    ).params.options.providerOptions;
    expect(providerOptions?.acpLaunchSpec).toBeUndefined();
  });

  it("creates a dynamic acp provider from a launch spec", () => {
    const provider = createProviderForId("acp-custom", {
      additionalWorkspaceWriteRoots: ["/extra-root"],
      acpLaunchSpec: dynamicAcpLaunchSpec,
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
    });

    expect(provider.id).toBe("acp-custom");
    // Model listing has no session, so the bridge only sees the static
    // provider options; the launch spec must ride them too.
    expect(provider.buildCommandPlan({ type: "model/list" })).toMatchObject({
      kind: "request",
      method: "model/list",
      params: {
        providerOptions: { acpLaunchSpec: dynamicAcpLaunchSpec },
      },
    });

    expect(provider.buildCommandPlan({ type: "model/list", lazy: true })).toMatchObject({
      method: "model/list",
      params: { lazy: true },
    });
    expect(
      provider.buildCommandPlan({ type: "model/list" }),
    ).not.toMatchObject({ params: { lazy: true } });

    const startPlan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        envVars: { ZCC_THREAD_ID: "thread-1" },
      },
      instructionMode: "append",
    });
    expect(startPlan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            acpLaunchSpec: dynamicAcpLaunchSpec,
            additionalWorkspaceWriteRoots: ["/extra-root"],
          },
        },
      },
    });
  });

  // Pi is the last bridge zcc delivers in the daemon bundle: its launch names
  // that bundled bridge instead of carrying an artifact hash.
  it("routes pi to its bundled canonical bridge", () => {
    const provider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: PI_BRIDGE_LAUNCH,
    });

    expect(provider.process.command).toBe("node");
    const bridgeEntry = provider.process.args.at(-3) ?? "";
    expect(bridgeEntry).toMatch(/plugins\/provider-pi\/src\/bridge\/bridge\.ts$/u);
    expect(existsSync(bridgeEntry)).toBe(true);
  });

  it("restores only declared host environment values with explicit overrides taking priority", () => {
    vi.stubEnv("ZCC_TEST_PROVIDER_OVERRIDE", "host-value");
    vi.stubEnv("ZCC_UNDECLARED_PROVIDER_SETTING", "must-not-inherit");
    try {
      const options = { additionalWorkspaceWriteRoots: [], bridgeLaunch: {
        ...PI_BRIDGE_LAUNCH,
        envPassthrough: ["ZCC_TEST_PROVIDER_OVERRIDE", "ZCC_MISSING_PROVIDER_SETTING"],
      } };
      expect(createProviderForId("pi", options).process.env).toEqual({ ZCC_TEST_PROVIDER_OVERRIDE: "host-value" });
      expect(createProviderForId("pi", { ...options, bridgeNodeEnv: { ZCC_TEST_PROVIDER_OVERRIDE: "explicit-value" } }).process.env)
        .toEqual({ ZCC_TEST_PROVIDER_OVERRIDE: "explicit-value" });
      expect(createProviderForId("pi", { additionalWorkspaceWriteRoots: [], bridgeLaunch: PI_BRIDGE_LAUNCH }).process.env).toEqual({});
    } finally { vi.unstubAllEnvs(); }
  });

  it("fills declared names the host env leaves unset from host-configured defaults", () => {
    vi.stubEnv("ZCC_TEST_PROVIDER_OVERRIDE", "host-value");
    vi.stubEnv("ZCC_MISSING_PROVIDER_SETTING", undefined);
    try {
      const provider = createProviderForId("pi", { additionalWorkspaceWriteRoots: [], bridgeLaunch: {
        ...PI_BRIDGE_LAUNCH,
        envPassthrough: ["ZCC_TEST_PROVIDER_OVERRIDE", "ZCC_MISSING_PROVIDER_SETTING"],
        envPassthroughDefaults: {
          ZCC_TEST_PROVIDER_OVERRIDE: "configured",
          ZCC_MISSING_PROVIDER_SETTING: "/configured/bin",
          ZCC_UNDECLARED_PROVIDER_SETTING: "ignored",
        },
      } });
      expect(provider.process.env).toEqual({
        ZCC_TEST_PROVIDER_OVERRIDE: "host-value",
        ZCC_MISSING_PROVIDER_SETTING: "/configured/bin",
      });
    } finally { vi.unstubAllEnvs(); }
  });

  // Every bridge-bound command carries a launch, so a missing one means the
  // caller has no bridge for this provider at all — not a lookup miss.
  it("rejects a provider with no bridge launch", () => {
    expect(() => createProviderForId("pi-mono")).toThrow(
      'Unsupported provider "pi-mono"',
    );
  });

  it("routes a plugin-delivered bridge artifact onto the generic adapter", () => {
    const provider = createProviderForId("echo-agent", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        source: {
          kind: "artifact",
          digest: "a".repeat(64),
          artifactPath: "/data/provider-bridges/artifact.mjs",
        },
        capabilities: {
          supportsServiceTier: false,
          permissionModes: ["full"],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: "none",
        },
      },
    });

    expect(provider.id).toBe("echo-agent");
    expect(provider.process.command).toBe("node");
    expectBridgeSpawn(provider, {
      module: "/data/provider-bridges/artifact.mjs",
    });
  });

  // Codex graduated onto this route, where its environment-level write roots
  // and its declared thread capabilities have to survive: both used to come
  // from the bundled-bridge branch this replaced. The write roots are a
  // host-local fact the server cannot supply at all, so the registry adds
  // them to the bridge's static provider options.
  it("carries environment write roots and declared capabilities onto an artifact bridge", () => {
    const provider = createProviderForId("codex", {
      additionalWorkspaceWriteRoots: ["/extra-root"],
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        source: {
          kind: "artifact",
          digest: "b".repeat(64),
          artifactPath: "/data/provider-bridges/codex.mjs",
        },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ["accept-edits", "auto", "full"],
          supportsThreadArchive: true,
          supportsThreadRename: true,
          fork: "checkpoint",
        },
      },
    });

    expect(provider.capabilities).toMatchObject({
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsFork: true,
      supportsSessionRewind: true,
      supportsServiceTier: true,
      permissionModes: ["accept-edits", "auto", "full"],
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
        workflowsEnabled: false,
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            additionalWorkspaceWriteRoots: ["/extra-root"],
          },
        },
      },
    });
  });

  it("runs plugin bridge artifacts under the configured bridge node runtime", () => {
    const bridgeNodeEnv = { ELECTRON_RUN_AS_NODE: "1" };
    const provider = createProviderForId("echo-agent", {
      additionalWorkspaceWriteRoots: [],
      bridgeNodeEnv,
      bridgeNodeExecutablePath: "/Applications/bb.app/Contents/MacOS/bb",
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        source: {
          kind: "artifact",
          digest: "b".repeat(64),
          artifactPath: "/data/provider-bridges/artifact.mjs",
        },
        capabilities: {
          supportsServiceTier: false,
          permissionModes: ["full"],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: "none",
        },
      },
    });
    expect(provider.process.command).toBe(
      "/Applications/bb.app/Contents/MacOS/bb",
    );
    expect(provider.process.env).toEqual(bridgeNodeEnv);
  });

  // The launch source, not the provider id, decides which binary runs: the
  // server states the delivery path and the runtime obeys it. A first-party id
  // is no longer a special case here — reservation of first-party ids is
  // server-side policy, and the daemon has already verified the artifact bytes.
  it("runs the artifact a launch names even for a first-party id", () => {
    const provider = createProviderForId("pi", {
      additionalWorkspaceWriteRoots: [],
      bridgeBundleDir: "/tmp",
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        source: {
          kind: "artifact",
          digest: "c".repeat(64),
          artifactPath: "/data/provider-bridges/graduated-pi.mjs",
        },
        capabilities: PI_BRIDGE_LAUNCH.capabilities,
      },
    });
    expectBridgeSpawn(provider, {
      module: "/data/provider-bridges/graduated-pi.mjs",
      bundleDir: "/tmp",
    });
  });

  it("refuses a bundled bridge id the daemon does not ship", () => {
    expect(() =>
      createProviderForId("pi", {
        additionalWorkspaceWriteRoots: [],
        bridgeLaunch: {
          pluginId: "provider-fixture",
          dataDir: "/data/plugins/provider-fixture/bridge-data",
          source: { kind: "daemon-bundled", id: "not-bundled" },
          capabilities: PI_BRIDGE_LAUNCH.capabilities,
        },
      }),
    ).toThrow(/"not-bundled" is not a bridge this daemon bundles/u);
  });

  it("honors a verified bridge launch for an id the registry does not know", () => {
    // The hash-verified artifact is its own routing authority: the server only
    // attaches a bridgeLaunch to providers it has routed onto the bridge
    // protocol, and the daemon has already verified the artifact bytes.
    const provider = createProviderForId("echo-agent", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        source: {
          kind: "artifact",
          digest: "d".repeat(64),
          artifactPath: "/data/provider-bridges/artifact.mjs",
        },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ["accept-edits", "full"],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: "none",
        },
      },
    });
    expectBridgeSpawn(provider, {
      module: "/data/provider-bridges/artifact.mjs",
    });
    // The transported declaration capabilities drive execution checks.
    expect(provider.capabilities.supportsServiceTier).toBe(true);
    expect(provider.capabilities.permissionModes).toEqual([
      "accept-edits",
      "full",
    ]);
  });
});
