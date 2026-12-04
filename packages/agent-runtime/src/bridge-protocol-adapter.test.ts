import type { ThreadEvent } from "@zana-ai/zcc-domain/thread-runtime";
import { DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG } from "@zana-ai/zcc-domain/thread-runtime";
import { describe, expect, it } from "vitest";
import { createBridgeProtocolAdapter } from "./bridge-protocol-adapter.js";
import type { AdapterCommand, ProviderExecutionContext } from "./provider-adapter.js";

function makeAdapter() {
  return createBridgeProtocolAdapter({
    id: "fake-bridge",
    displayName: "Fake Bridge",
    capabilities: {
      supportsThreadArchive: false,
      supportsThreadRename: false,
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      fork: "checkpoint",
      permissionModes: ["full"],
    },
    process: { command: "node", args: ["fake-bridge.mjs"] },
  });
}

function completeHandshake(
  adapter: ReturnType<typeof makeAdapter>,
  capabilities: Record<string, unknown>,
): void {
  const requests = adapter.buildPostInitializeRequests?.() ?? [];
  expect(requests).toHaveLength(1);
  requests[0]?.onResult({ protocolVersion: 2, capabilities: { grammarVersions: [3, 3], ...capabilities } });
}

const fullModeOptions: ProviderExecutionContext = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
  claudeCodeMockCliTraffic: DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
  workflowsEnabled: false,
};

describe("handshake gating", () => {
  it("never sends capability-gated methods a bridge did not advertise", () => {
    const adapter = makeAdapter();
    const before = adapter.buildCommandPlan({
      type: "thread/name/set",
      threadId: "thr_1",
      providerThreadId: "p_1",
      title: "New title",
    });
    expect(before).toMatchObject({ kind: "noop" });

    completeHandshake(adapter, { threadRename: true, threadArchive: true });

    expect(
      adapter.buildCommandPlan({
        type: "thread/name/set",
        threadId: "thr_1",
        providerThreadId: "p_1",
        title: "New title",
      }),
    ).toMatchObject({ kind: "request", method: "thread/name/set" });
    expect(
      adapter.buildCommandPlan({
        type: "thread/archive",
        threadId: "thr_1",
        providerThreadId: "p_1",
      }),
    ).toMatchObject({ kind: "request", method: "thread/archive" });
    expect(
      adapter.buildCommandPlan({
        type: "thread/goal/clear",
        threadId: "thr_1",
        providerThreadId: "p_1",
      }),
    ).toMatchObject({ kind: "noop" });
  });

  it("moves approval policy ownership per the handshake", () => {
    const adapter = makeAdapter();
    expect(adapter.approvalEnforcedBy).toBe("runtime");
    completeHandshake(adapter, { approvalEnforcedBy: "provider" });
    expect(adapter.approvalEnforcedBy).toBe("provider");
  });
});

describe("thread/backgroundTask/stop", () => {
  function openItem(adapter: ReturnType<typeof makeAdapter>, threadId: string, providerItemId: string): string {
    adapter.translateEvent({
      jsonrpc: "2.0",
      method: "thread/delta",
      params: { threadId, deltas: [{ kind: "turn.open" }] },
    });
    const events = adapter.translateEvent({
      jsonrpc: "2.0",
      method: "thread/delta",
      params: {
        threadId,
        deltas: [{ kind: "item.open", key: { providerItemId }, item: { type: "command", command: "sleep 100", cwd: "/repo" } }],
      },
    });
    const started = events.find((event) => event.type === "item/started");
    if (started?.type !== "item/started") throw new Error("Item did not start");
    return started.item.id;
  }

  const stop = (adapter: ReturnType<typeof makeAdapter>, itemId: string) =>
    adapter.buildCommandPlan({
      type: "thread/backgroundTask/stop",
      threadId: "thr_1",
      providerThreadId: "p_1",
      itemId,
    });

  it("is a noop for an item the assembler never minted", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { backgroundTaskStop: true });
    expect(stop(adapter, "item_unknown")).toEqual({
      kind: "noop",
      reason: "unknown background task item",
    });
  });

  it("sends the provider item id when the bridge advertised the capability", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { backgroundTaskStop: true });
    const itemId = openItem(adapter, "thr_1", "native-task-1");
    expect(itemId).not.toBe("native-task-1");
    expect(stop(adapter, itemId)).toEqual({
      kind: "request",
      method: "thread/backgroundTask/stop",
      params: { threadId: "thr_1", providerThreadId: "p_1", providerItemId: "native-task-1" },
    });
  });

  it("is a noop for a known item when the capability is not advertised", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, {});
    const itemId = openItem(adapter, "thr_1", "native-task-1");
    expect(stop(adapter, itemId)).toMatchObject({
      kind: "noop",
      reason: "backgroundTaskStop not advertised",
    });
  });
});

describe("thread/settings", () => {
  const settingsCommand: Extract<AdapterCommand, { type: "thread/settings" }> = {
    type: "thread/settings",
    threadId: "thr_1",
    providerThreadId: "p_1",
    revision: 4,
    fromMode: "accept-edits",
    options: {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
      additionalWorkspaceWriteRoots: [],
      gitWritableRoots: [],
    },
  };

  it("is a noop before the handshake and when the capability is not advertised", () => {
    const adapter = makeAdapter();
    expect(adapter.buildCommandPlan(settingsCommand)).toMatchObject({
      kind: "noop",
      reason: "threadSettings not advertised",
    });
    completeHandshake(adapter, { threadSettings: false });
    expect(adapter.buildCommandPlan(settingsCommand)).toMatchObject({ kind: "noop" });
  });

  it("sends the full option set and revision when the bridge advertised threadSettings", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { threadSettings: true });
    expect(adapter.buildCommandPlan(settingsCommand)).toEqual({
      kind: "request",
      method: "thread/settings",
      params: {
        threadId: "thr_1",
        providerThreadId: "p_1",
        revision: 4,
        fromMode: "accept-edits",
        options: settingsCommand.options,
      },
    });
  });

  it("omits fromMode when the previous mode is unknown", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { threadSettings: true });
    const { fromMode: _omit, ...withoutFrom } = settingsCommand;
    const plan = adapter.buildCommandPlan(withoutFrom);
    expect(plan.kind === "request" && "fromMode" in (plan.params as object)).toBe(false);
  });
});

describe("fork narrowing", () => {
  const forkCommand = {
    type: "thread/fork",
    threadId: "thr_2",
    cwd: "/w",
    sourceProviderThreadId: "p_1",
    options: fullModeOptions,
    instructionMode: "replace",
  } as const;

  it("refuses a fork the handshake does not support, however the declaration reads", () => {
    // The declaration says fork: "checkpoint" (makeAdapter), so only the
    // handshake can stop the request from reaching a bridge that cannot fork.
    const adapter = makeAdapter();
    completeHandshake(adapter, {});
    expect(() => adapter.buildCommandPlan(forkCommand)).toThrow(
      /does not support forking/u,
    );
  });

  it("refuses a checkpoint fork on a tip-only bridge but allows a tip fork", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { fork: "tip" });
    expect(() =>
      adapter.buildCommandPlan({
        ...forkCommand,
        sourceProviderCheckpointId: "ckpt_1",
      }),
    ).toThrow(/only fork at the end of a session/u);
    expect(adapter.buildCommandPlan(forkCommand)).toMatchObject({
      kind: "request",
      method: "thread/fork",
    });
  });

  it("allows a checkpoint fork on a checkpoint bridge", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { fork: "checkpoint" });
    expect(
      adapter.buildCommandPlan({
        ...forkCommand,
        sourceProviderCheckpointId: "ckpt_1",
      }),
    ).toMatchObject({
      kind: "request",
      method: "thread/fork",
      params: { sourceProviderCheckpointId: "ckpt_1" },
    });
  });
});

describe("thread/stop intent", () => {
  it("derives interrupt for an active turn and release for an idle stop", () => {
    const adapter = makeAdapter();
    expect(
      adapter.buildCommandPlan({
        type: "thread/stop",
        threadId: "thr_1",
        providerThreadId: "p_1",
        activeTurnId: "turn_9",
      }),
    ).toMatchObject({
      params: { intent: "interrupt", activeTurnId: "turn_9" },
    });
    expect(
      adapter.buildCommandPlan({
        type: "thread/stop",
        threadId: "thr_1",
        providerThreadId: "p_1",
        activeTurnId: null,
      }),
    ).toMatchObject({ params: { intent: "release", activeTurnId: null } });
  });
});

describe("outbound turn identity", () => {
  function openTurn(adapter: ReturnType<typeof makeAdapter>, threadId: string, providerTurnId?: string): string {
    const events = adapter.translateEvent({
      jsonrpc: "2.0",
      method: "thread/delta",
      params: { threadId, deltas: [{ kind: "turn.open", ...(providerTurnId ? { providerTurnId } : {}) }] },
    });
    const started = events.find((event) => event.type === "turn/started");
    if (started?.scope.kind !== "turn") throw new Error("Turn did not start");
    return started.scope.turnId;
  }

  function steer(adapter: ReturnType<typeof makeAdapter>, threadId: string, turnId: string) {
    return adapter.buildCommandPlan({
      type: "turn/steer", threadId, providerThreadId: "provider-thread",
      expectedTurnId: turnId, input: [{ type: "text", text: "Send now", mentions: [] }],
      clientRequestId: "creq_abcdefghjk", options: fullModeOptions,
    });
  }

  it("translates assembled turn ids back to native ids for steering and acceptance", () => {
    const adapter = makeAdapter();
    const nativeId = "01a0df80-9551-7660-bfe1-6a4f17748323";
    const turnId = openTurn(adapter, "thr_1", nativeId);
    expect(turnId).not.toBe(nativeId);
    expect(steer(adapter, "thr_1", turnId)).toMatchObject({
      method: "turn/steer", params: { expectedTurnId: nativeId },
    });
    expect(adapter.translateEvent({
      jsonrpc: "2.0", method: "thread/delta",
      params: { threadId: "thr_1", deltas: [{
        kind: "input.accepted", providerTurnId: nativeId, clientRequestId: "creq_abcdefghjk",
      }] },
    })).toMatchObject([{
      type: "turn/input/accepted", scope: { kind: "turn", turnId },
    }]);
  });

  it("translates interrupt ids using only the target thread's mapping", () => {
    const adapter = makeAdapter();
    const one = openTurn(adapter, "thr_1", "native-one");
    const two = openTurn(adapter, "thr_2", "native-two");
    for (const [threadId, turnId, nativeId] of [["thr_1", one, "native-one"], ["thr_2", two, "native-two"]] as const) {
      expect(adapter.buildCommandPlan({
        type: "thread/stop", threadId, providerThreadId: "provider-thread", activeTurnId: turnId,
      })).toMatchObject({ params: { intent: "interrupt", activeTurnId: nativeId } });
      expect(steer(adapter, threadId, turnId)).toMatchObject({ params: { expectedTurnId: nativeId } });
    }
    expect(steer(adapter, "unknown-thread", one)).toMatchObject({ params: { expectedTurnId: one } });
  });

  it("preserves ids for bridges without native turn ids and leaves idle release unchanged", () => {
    const adapter = makeAdapter();
    const turnId = openTurn(adapter, "thr_1");
    expect(steer(adapter, "thr_1", turnId)).toMatchObject({ params: { expectedTurnId: turnId } });
    expect(adapter.buildCommandPlan({
      type: "thread/stop", threadId: "thr_1", providerThreadId: "provider-thread", activeTurnId: turnId,
    })).toMatchObject({ params: { intent: "interrupt", activeTurnId: turnId } });
    expect(adapter.buildCommandPlan({
      type: "thread/stop", threadId: "thr_1", providerThreadId: "provider-thread", activeTurnId: null,
    })).toMatchObject({ params: { intent: "release", activeTurnId: null } });
  });
});

describe("provider maintenance mapping", () => {
  it("sends provider/health with the adapter id", () => {
    const adapter = makeAdapter();
    expect(adapter.buildCommandPlan({ type: "provider/health", cwd: "/tmp/proj" })).toMatchObject({
      kind: "request",
      method: "provider/health",
      params: { providerId: "fake-bridge", cwd: "/tmp/proj" },
    });
  });
});

describe("options mapping", () => {
  it("keeps core fields top-level and packs provider-flavored fields opaquely", () => {
    const adapter = makeAdapter();
    const plan = adapter.buildCommandPlan({
      type: "turn/start",
      threadId: "thr_1",
      providerThreadId: "p_1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      clientRequestId: "creq_abcdefghjk",
      options: {
        ...fullModeOptions,
        model: "gpt-5.6-sol",
        workflowsEnabled: true,
        memoryEnabled: false,
        providerOptions: { acpMode: "plan" },
      },
    });
    expect(plan).toMatchObject({
      kind: "request",
      params: {
        options: {
          model: "gpt-5.6-sol",
          permissionMode: "full",
          providerOptions: {
            workflowsEnabled: true,
            memoryEnabled: false,
            acpMode: "plan",
            claudeCodeMockCliTraffic:
              DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
          },
        },
      },
    });
    const options = (plan as { params: { options: Record<string, unknown> } })
      .params.options;
    expect(options).not.toHaveProperty("workflowsEnabled");
    expect(options).not.toHaveProperty("skillRoots");
    expect((options.providerOptions as Record<string, unknown>)).not.toHaveProperty("providerOptions");
  });
});

describe("skills/configure", () => {
  it("forwards every provider flavor of skill root as canonical roots", () => {
    const adapter = makeAdapter();
    const plan = adapter.buildCommandPlan({
      type: "skills/configure",
      skillRoots: [
        {
          id: "root_claude",
          providerId: "claude-code",
          localPluginPath: "/staged/claude-plugin",
        },
        {
          id: "root_codex",
          providerId: "codex",
          skillDirectoryRootPath: "/staged/codex-skills",
        },
        {
          id: "root_pi",
          providerId: "pi",
          skillDirectoryRootPath: "/staged/pi-skills",
        },
        {
          id: "root_acp",
          providerId: "acp",
          skillDirectoryRootPath: "/staged/acp-skills",
          skills: [{ name: "deploy", description: "Ship the app." }],
        },
      ],
    });

    expect(plan).toEqual({
      kind: "request",
      method: "skills/configure",
      params: {
        roots: [
          { id: "root_claude", path: "/staged/claude-plugin", skills: [] },
          { id: "root_codex", path: "/staged/codex-skills", skills: [] },
          { id: "root_pi", path: "/staged/pi-skills", skills: [] },
          {
            id: "root_acp",
            path: "/staged/acp-skills",
            skills: [{ name: "deploy", description: "Ship the app." }],
          },
        ],
      },
    });
  });
});

describe("translateEvent", () => {
  const validEvent: ThreadEvent = {
    type: "turn/started",
    threadId: "thr_1",
    providerThreadId: "p_1",
    scope: { kind: "turn", turnId: "bturn_1" },
  };

  it("assembles valid thread/delta payloads and ignores retired thread/event", () => {
    const adapter = makeAdapter();
    expect(
      adapter.translateEvent({
        jsonrpc: "2.0",
        method: "thread/event",
        params: { threadId: "thr_1", event: validEvent },
      }),
    ).toStrictEqual([]);
    expect(
      adapter.translateEvent({
        jsonrpc: "2.0",
        method: "thread/delta",
        params: {
          threadId: "thr_1",
          deltas: [{ kind: "turn.open" }],
        },
      }),
    ).toMatchObject([{ type: "turn/started" }]);
  });

  // The reaper's only view of provider work zcc cannot see in the timeline.
  // Codex models native subagents as tool calls, so a thread with a live child
  // agent looks idle without this; a bridge that never reports reads as idle.
  it("tracks thread/openWork per thread without emitting a timeline event", () => {
    const adapter = makeAdapter();
    const work = { providerThreadId: "codex-1", threadId: "thr_1" };
    expect(adapter.hasOpenThreadWork?.(work)).toBe(false);

    expect(
      adapter.translateEvent({
        jsonrpc: "2.0",
        method: "thread/openWork",
        params: { threadId: "thr_1", open: true },
      }),
    ).toStrictEqual([]);
    expect(adapter.hasOpenThreadWork?.(work)).toBe(true);
    expect(
      adapter.hasOpenThreadWork?.({
        providerThreadId: "codex-2",
        threadId: "thr_2",
      }),
    ).toBe(false);

    adapter.translateEvent({
      jsonrpc: "2.0",
      method: "thread/openWork",
      params: { threadId: "thr_1", open: false },
    });
    expect(adapter.hasOpenThreadWork?.(work)).toBe(false);
  });

  it("surfaces session/replaced as a visible warning with the context fate", () => {
    const adapter = makeAdapter();
    const events = adapter.translateEvent({
      jsonrpc: "2.0",
      method: "session/replaced",
      params: {
        threadId: "thr_1",
        providerThreadId: "p_2",
        reason: "model change required a session rebuild",
        contextLost: true,
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "provider/warning",
      threadId: "thr_1",
      providerThreadId: "p_2",
      details: "model change required a session rebuild",
    });
    expect((events[0] as { summary?: string }).summary).toContain(
      "context was lost",
    );
  });
});

describe("inbound request decoding", () => {
  it("decodes canonical tool calls and rejects other methods", () => {
    const adapter = makeAdapter();
    const decoded = adapter.decodeToolCallRequest({
      id: 7,
      method: "item/tool/call",
      params: {
        providerThreadId: "p_1",
        turnId: null,
        callId: "call_1",
        tool: "ask_user_question",
        arguments: { q: "hi" },
      },
    });
    expect(decoded).toMatchObject({
      requestId: 7,
      providerThreadId: "p_1",
      turnId: null,
      tool: "ask_user_question",
    });
    expect(
      adapter.decodeToolCallRequest({
        id: 8,
        method: "acp/permission/request",
        params: {},
      }),
    ).toBeNull();
  });

  it("decodes canonical interaction requests with the domain payload", () => {
    const adapter = makeAdapter();
    const decoded = adapter.decodeInteractiveRequest?.({
      id: 9,
      method: "interaction/request",
      params: {
        providerThreadId: "p_1",
        turnId: "bturn_1",
        payload: {
          kind: "approval",
          subject: {
            kind: "command",
            itemId: "item_1",
            command: "rm -rf ./scratch",
            cwd: null,
            actions: [],
            sessionGrant: null,
          },
          reason: null,
          availableDecisions: ["allow_once", "deny"],
        },
      },
    });
    expect(decoded).toMatchObject({
      requestId: 9,
      providerThreadId: "p_1",
      turnId: "bturn_1",
      payload: { kind: "approval" },
    });
  });
});

describe("buildCommandPlan lifecycle commands", () => {
  it("plans initialize as a noop because the handshake runs post-spawn", () => {
    const adapter = makeAdapter();
    expect(adapter.buildCommandPlan({ type: "initialize" })).toEqual({
      kind: "noop",
      reason: "initialize handled post-spawn",
    });
  });

  it("plans thread/resume with the provider thread id and wire options", () => {
    const adapter = makeAdapter();
    const plan = adapter.buildCommandPlan({
      type: "thread/resume",
      threadId: "thr_1",
      cwd: "/w",
      providerThreadId: "p_1",
      options: fullModeOptions,
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/resume",
      params: {
        threadId: "thr_1",
        cwd: "/w",
        providerThreadId: "p_1",
        instructionMode: "append",
      },
    });
    expect(plan.kind === "request" ? plan.params : {}).not.toHaveProperty(
      "dynamicTools",
    );
  });

  it("forwards requireNativeLoad on resume only when set", () => {
    const adapter = makeAdapter();
    const command = {
      type: "thread/resume" as const,
      threadId: "thr_1",
      cwd: "/w",
      providerThreadId: "p_1",
      options: fullModeOptions,
      instructionMode: "append" as const,
    };
    const strict = adapter.buildCommandPlan({ ...command, requireNativeLoad: true });
    expect(strict).toMatchObject({
      kind: "request",
      params: { requireNativeLoad: true },
    });
    const plain = adapter.buildCommandPlan(command);
    expect(plain.kind === "request" ? plain.params : {}).not.toHaveProperty(
      "requireNativeLoad",
    );
  });

  it("forwards dynamic and disallowed tools on resume when provided", () => {
    const adapter = makeAdapter();
    const plan = adapter.buildCommandPlan({
      type: "thread/resume",
      threadId: "thr_1",
      cwd: "/w",
      providerThreadId: "p_1",
      options: fullModeOptions,
      instructionMode: "replace",
      disallowedTools: ["Bash"],
    });
    expect(plan).toMatchObject({
      kind: "request",
      params: { disallowedTools: ["Bash"], instructionMode: "replace" },
    });
  });

  it("forwards plugin MCP servers on start and resume only when provided", () => {
    const adapter = makeAdapter();
    const mcpServers = [{ name: "plugin_a_s", type: "stdio", command: "node" }];
    const base = { threadId: "thr_1", cwd: "/w", options: fullModeOptions, instructionMode: "append" as const };
    const start = adapter.buildCommandPlan({ type: "thread/start", ...base, mcpServers });
    const resume = adapter.buildCommandPlan({ type: "thread/resume", ...base, providerThreadId: "p_1", mcpServers });
    for (const plan of [start, resume]) {
      expect(plan).toMatchObject({ kind: "request", params: { mcpServers } });
    }
    const none = adapter.buildCommandPlan({ type: "thread/start", ...base });
    expect(none.kind === "request" ? none.params : {}).not.toHaveProperty("mcpServers");
  });

  it("plans thread/discard as an ungated request", () => {
    const adapter = makeAdapter();
    expect(
      adapter.buildCommandPlan({
        type: "thread/discard",
        threadId: "thr_1",
        providerThreadId: "p_1",
      }),
    ).toEqual({
      kind: "request",
      method: "thread/discard",
      params: { threadId: "thr_1", providerThreadId: "p_1" },
    });
  });

  it("gates thread/unarchive on the threadArchive capability", () => {
    const adapter = makeAdapter();
    const command = {
      type: "thread/unarchive",
      threadId: "thr_1",
      providerThreadId: "p_1",
    } as const;
    expect(adapter.buildCommandPlan(command)).toMatchObject({ kind: "noop" });
    completeHandshake(adapter, { threadArchive: true });
    expect(adapter.buildCommandPlan(command)).toEqual({
      kind: "request",
      method: "thread/unarchive",
      params: { threadId: "thr_1", providerThreadId: "p_1" },
    });
  });

  it("sends thread/goal/clear once the bridge advertises threadGoalClear", () => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { threadGoalClear: true });
    expect(
      adapter.buildCommandPlan({
        type: "thread/goal/clear",
        threadId: "thr_1",
        providerThreadId: "p_1",
      }),
    ).toEqual({
      kind: "request",
      method: "thread/goal/clear",
      params: { threadId: "thr_1", providerThreadId: "p_1" },
    });
  });
});

describe("sessionKind wire forwarding", () => {
  const base = { threadId: "t1", cwd: "/w", options: fullModeOptions, instructionMode: "append" as const };

  it.each([
    ["thread/start", {}],
    ["thread/resume", { providerThreadId: "p1" }],
    ["thread/fork", { sourceProviderThreadId: "p1" }],
  ] as const)("%s carries provider identity and sessionKind only when set", (type, extra) => {
    const adapter = makeAdapter();
    completeHandshake(adapter, { fork: "checkpoint" });
    const withKind = adapter.buildCommandPlan({ type, ...base, ...extra, sessionKind: "automated" } as never);
    expect(withKind).toMatchObject({
      kind: "request",
      params: { providerId: "fake-bridge", sessionKind: "automated" },
    });
    const without = adapter.buildCommandPlan({ type, ...base, ...extra } as never);
    expect((without as { params: Record<string, unknown> }).params.providerId).toBe("fake-bridge");
    expect((without as { params: Record<string, unknown> }).params).not.toHaveProperty("sessionKind");
  });
});
