import { describe, expect, it } from "vitest";
import type { RuntimePermissionPolicy } from "@zana-ai/zcc-domain/thread-runtime";
import {
  buildClaudeSessionParams,
  buildClaudeTurnParams,
  stripLeadingPlanCommandText,
  type ClaudeSessionExecutionOptions,
} from "./session-params.js";

const EXECUTION_CONTEXT = {
  model: "claude-sonnet-5",
  reasoningLevel: "high",
  claudeCodePermissionMode: "plan",
  workflowsEnabled: true,
  idleQueryReleaseEnabled: true,
  chromeEnabled: true,
  sandboxEnabled: false,
  memoryEnabled: false,
  providerSubagentsEnabled: false,
  instructions: "Session instructions",
  envVars: { ZCC_TEST: "1" },
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} satisfies ClaudeSessionExecutionOptions;

function toCanonicalWireOptions(options: typeof EXECUTION_CONTEXT) {
  const {
    claudeCodePermissionMode,
    workflowsEnabled,
    idleQueryReleaseEnabled,
    chromeEnabled,
    sandboxEnabled,
    memoryEnabled,
    providerSubagentsEnabled,
    ...core
  } = options;
  return {
    ...core,
    providerOptions: {
      claudeCodePermissionMode,
      workflowsEnabled,
      idleQueryReleaseEnabled,
      chromeEnabled,
      sandboxEnabled,
      memoryEnabled,
      providerSubagentsEnabled,
    },
  };
}

const WORKSPACE_ACCEPT_EDITS_POLICY = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const WORKSPACE_AUTO_POLICY = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const FULL_POLICY = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
} satisfies RuntimePermissionPolicy;

describe("buildClaudeSessionParams", () => {
  it.each([undefined, true, false])("resolves sandboxEnabled=%s without changing the workspace permission policy", sandboxEnabled => {
    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        ...WORKSPACE_ACCEPT_EDITS_POLICY,
        providerOptions: { sandboxEnabled },
      },
    });

    expect(params.sandboxEnabled).toBe(sandboxEnabled ?? true);
    expect(params.permissionMode).toBe("acceptEdits");
    expect(params.permissionScope).toBe("workspace");
    expect(params.permissionEscalation).toBe("deny");
  });

  it("maps every claude-flavored knob out of the providerOptions bag", () => {
    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      dynamicTools: [
        { name: "tool", description: "desc", inputSchema: { type: "object" } },
      ],
      disallowedTools: ["WebSearch"],
      options: toCanonicalWireOptions(EXECUTION_CONTEXT),
    });

    expect(params).toMatchObject({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      permissionMode: "plan",
      workflowsEnabled: true,
      idleQueryReleaseEnabled: true,
      chromeEnabled: true,
      sandboxEnabled: false,
      memoryEnabled: false,
      providerSubagentsEnabled: false,
      model: "claude-sonnet-5",
      reasoningLevel: "high",
      disallowedTools: ["WebSearch"],
      config: { envVars: { ZCC_TEST: "1" } },
    });
    expect(params.baseInstructions).toContain("Session instructions");
  });

  it("passes the daemon's extra workspace write roots from the providerOptions bag", () => {
    const shared = {
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append" as const,
    };
    const additionalWorkspaceWriteRoots = ["/tmp/thread-storage"];
    const canonical = buildClaudeSessionParams({
      ...shared,
      options: {
        ...toCanonicalWireOptions(EXECUTION_CONTEXT),
        providerOptions: {
          ...toCanonicalWireOptions(EXECUTION_CONTEXT).providerOptions,
          additionalWorkspaceWriteRoots,
        },
      },
    });

    expect(canonical.additionalWorkspaceWriteRoots).toEqual(
      additionalWorkspaceWriteRoots,
    );
  });

  it("maps skillAllowlist to SDK skills, keeping an empty list and omitting when unset", () => {
    const shared = { threadId: "thread-1", cwd: "/tmp/worktree", instructionMode: "append" as const };
    const withList = (skillAllowlist?: string[]) => buildClaudeSessionParams({
      ...shared,
      options: {
        ...toCanonicalWireOptions(EXECUTION_CONTEXT),
        providerOptions: {
          ...toCanonicalWireOptions(EXECUTION_CONTEXT).providerOptions,
          ...(skillAllowlist ? { skillAllowlist } : {}),
        },
      },
    });
    expect(withList(["review", "zcc-inbox"]).skills).toEqual(["review", ":review", "zcc-inbox", ":zcc-inbox"]);
    expect(withList(["plug:foo", ":bar"]).skills).toEqual(["plug:foo", ":bar"]);
    expect(withList([]).skills).toEqual([]);
    expect(withList()).not.toHaveProperty("skills");
  });

  it("falls back to provider defaults when the providerOptions bag is absent", () => {
    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: FULL_POLICY,
    });
    expect(params).toMatchObject({
      workflowsEnabled: false,
      idleQueryReleaseEnabled: false,
      chromeEnabled: false,
      sandboxEnabled: true,
      permissionMode: "bypassPermissions",
      approvedPlanPermissionMode: "bypassPermissions",
    });

    expect(
      buildClaudeSessionParams({
        threadId: "thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...FULL_POLICY,
          providerOptions: { workflowsEnabled: false },
        },
      }).workflowsEnabled,
    ).toBe(false);
    expect(
      buildClaudeSessionParams({
        threadId: "thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...FULL_POLICY,
          providerOptions: { workflowsEnabled: true },
        },
      }).workflowsEnabled,
    ).toBe(true);
  });
});

const EXTRA_WORKSPACE_WRITE_ROOTS = [
  "/repo/.git/worktrees/bb13",
  "/repo/.git/objects",
];

function toWireOptionsWithRoots(args: {
  policy: RuntimePermissionPolicy;
  additionalWorkspaceWriteRoots: string[];
}) {
  return {
    ...args.policy,
    providerOptions: {
      workflowsEnabled: false,
      additionalWorkspaceWriteRoots: args.additionalWorkspaceWriteRoots,
    },
  };
}

describe("claude session workspace-write roots", () => {
  it("includes construction-level workspace-write roots", () => {
    const params = buildClaudeSessionParams({
      threadId: "bb-thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: toWireOptionsWithRoots({
        policy: WORKSPACE_ACCEPT_EDITS_POLICY,
        additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
      }),
    });

    expect(params).toMatchObject({
      additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
    });
  });

  it("omits empty workspace-write roots", () => {
    expect(
      buildClaudeSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: toWireOptionsWithRoots({
          policy: WORKSPACE_ACCEPT_EDITS_POLICY,
          additionalWorkspaceWriteRoots: [],
        }),
      }),
    ).not.toHaveProperty("additionalWorkspaceWriteRoots");
  });

  it("shares workspace roots with auto but omits them for full", () => {
    const shared = {
      cwd: "/tmp/worktree",
      instructionMode: "append" as const,
    };
    const autoParams = buildClaudeSessionParams({
      ...shared,
      threadId: "bb-thread-readonly",
      options: toWireOptionsWithRoots({
        policy: WORKSPACE_AUTO_POLICY,
        additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
      }),
    });
    const fullParams = buildClaudeSessionParams({
      ...shared,
      threadId: "bb-thread-full",
      options: toWireOptionsWithRoots({
        policy: FULL_POLICY,
        additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
      }),
    });

    expect(autoParams).toMatchObject({
      permissionMode: "auto",
      additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
    });
    expect(fullParams).not.toHaveProperty("additionalWorkspaceWriteRoots");
  });
});

describe("claude session option passthrough", () => {
  it("passes through model, env vars, instructions, max reasoning level, and dynamic tools", () => {
    const params = buildClaudeSessionParams({
      threadId: "bb-thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        ...WORKSPACE_ACCEPT_EDITS_POLICY,
        permissionEscalation: "ask",
        providerOptions: {
          workflowsEnabled: false,
        },
        model: "claude-opus-4-7",
        instructions: "Focus on the failing tests first.",
        reasoningLevel: "max",
        envVars: {
          "BAD.KEY": "ignored",
          TEST_VAR: "123",
        },
      },
      dynamicTools: [
        {
          name: "bb_test_ping",
          description: "Ping the host",
          inputSchema: {
            type: "object",
            properties: {
              ping: { type: "boolean" },
            },
            required: ["ping"],
          },
        },
      ],
      disallowedTools: ["ExitPlanMode", "NotebookEdit", "Task"],
    });

    expect(params).toMatchObject({
      threadId: "bb-thread-1",
      model: "claude-opus-4-7",
      reasoningLevel: "max",
      permissionMode: "acceptEdits",
      permissionEscalation: "ask",
      baseInstructions: expect.stringContaining(
        "Focus on the failing tests first.",
      ),
      dynamicTools: [
        {
          name: "bb_test_ping",
          description: "Ping the host",
          inputSchema: {
            type: "object",
            properties: {
              ping: { type: "boolean" },
            },
            required: ["ping"],
          },
        },
      ],
      disallowedTools: ["ExitPlanMode", "NotebookEdit", "Task"],
    });
    expect(params).toMatchObject({
      config: {
        envVars: { TEST_VAR: "123" },
      },
    });
    expect(
      (params as { config: { envVars: Record<string, string> } }).config
        .envVars,
    ).not.toHaveProperty("BAD.KEY");
  });

  it("maps automatic review to Claude auto", () => {
    const params = buildClaudeSessionParams({
      threadId: "bb-thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        ...WORKSPACE_AUTO_POLICY,
        permissionEscalation: "deny",
        providerOptions: {
          workflowsEnabled: false,
        },
      },
    });

    expect(params).toMatchObject({
      permissionMode: "auto",
      permissionEscalation: "deny",
    });
  });

  it("ignores escalation in full permission mode", () => {
    const params = buildClaudeSessionParams({
      threadId: "bb-thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        ...FULL_POLICY,
        providerOptions: {
          workflowsEnabled: false,
        },
      },
    });

    expect(params).toMatchObject({
      permissionMode: "bypassPermissions",
      permissionEscalation: null,
    });
  });
});

describe("stripLeadingPlanCommandText", () => {
  it("strips /plan plus the following separator", () => {
    expect(stripLeadingPlanCommandText("/plan inspect")).toBe("inspect");
    expect(stripLeadingPlanCommandText("/plan\ninspect")).toBe("inspect");
    expect(stripLeadingPlanCommandText("/PLAN Test")).toBe("Test");
    expect(stripLeadingPlanCommandText("/plan")).toBe("");
  });

  it("leaves unrelated text alone", () => {
    expect(stripLeadingPlanCommandText("/planning notes")).toBe("/planning notes");
    expect(stripLeadingPlanCommandText("please /plan later")).toBe("please /plan later");
  });
});

describe("buildClaudeTurnParams", () => {
  it.each([true, false])("carries sandboxEnabled=%s into follow-up turns", sandboxEnabled => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1", providerThreadId: "provider-1", input: [{ type: "text", text: "continue", mentions: [] }],
      options: { ...WORKSPACE_ACCEPT_EDITS_POLICY, providerOptions: { sandboxEnabled } },
    });
    expect(params.sandboxEnabled).toBe(sandboxEnabled);
    expect(params.permissionMode).toBe("acceptEdits");
  });

  it("leaves live-setting knobs undefined when providerOptions omits them, so the session keeps its current values", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });
    expect(params.workflowsEnabled).toBeUndefined();
    expect(params.idleQueryReleaseEnabled).toBeUndefined();
    expect(params.chromeEnabled).toBeUndefined();
    expect(params.sandboxEnabled).toBeUndefined();
    expect(params.memoryEnabled).toBeUndefined();
    expect(params.providerSubagentsEnabled).toBeUndefined();
    expect(params.permissionEscalation).toBeNull();
  });

  it("strips the /plan command mention that opened plan mode", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [
        {
          type: "text",
          text: "/plan inspect the failing test",
          mentions: [
            {
              start: 0,
              end: 5,
              resource: {
                kind: "command",
                trigger: "/",
                name: "plan",
                source: "command",
                origin: "user",
                label: "plan",
                argumentHint: null,
              },
            },
          ],
        },
      ],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { claudeCodePermissionMode: "plan" },
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "inspect the failing test", mentions: [] },
    ]);
    expect(params.claudeCodePermissionMode).toBe("plan");
  });

  it("strips a leading /plan prefix when mentions were dropped at the host boundary", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{
        type: "text",
        text: "/plan Test, draft a plan in 3 steps",
        mentions: [],
      }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { claudeCodePermissionMode: "plan" },
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "Test, draft a plan in 3 steps", mentions: [] },
    ]);
  });

  it("does not treat /planning as a plan command prefix", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "/planning notes", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { claudeCodePermissionMode: "plan" },
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "/planning notes", mentions: [] },
    ]);
  });

  it("replaces a bare /plan with a fallback prompt so the SDK is not sent a slash command", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "/plan", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { claudeCodePermissionMode: "plan" },
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "Draft a plan.", mentions: [] },
    ]);
  });

  it("strips a leading /plan prefix even when plan mode was not packed", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "/plan inspect", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "inspect", mentions: [] },
    ]);
    expect(params).not.toHaveProperty("claudeCodePermissionMode");
  });

  it("omits claudeCodePermissionMode when the turn does not open plan mode", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { workflowsEnabled: true },
      },
    });
    expect(params).not.toHaveProperty("claudeCodePermissionMode");
  });
});

describe("buildClaudeSessionParams plugin MCP servers", () => {
  const server = {
    name: "plugin_demo_srv",
    type: "stdio",
    command: "node",
    args: ["srv.js"],
    env: { TOKEN: "x" },
  };
  function build(mcpServers?: (typeof server)[]) {
    return buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      mcpServers,
      options: toCanonicalWireOptions(EXECUTION_CONTEXT),
    });
  }

  it("copies each server instead of aliasing the caller's objects", () => {
    const input = [server];
    const params = build(input);
    expect(params.mcpServers).toEqual([server]);
    expect((params.mcpServers as unknown[] | undefined)?.[0]).not.toBe(server);
    expect(params.mcpServers).not.toBe(input);
  });

  it("omits mcpServers when undefined or empty", () => {
    expect(build(undefined)).not.toHaveProperty("mcpServers");
    expect(build([])).not.toHaveProperty("mcpServers");
  });
});
