// Protocol canary against a REAL `claude` binary. Modern Claude speaks the CLI's
// undocumented stream-json control protocol, so a CLI release can break it
// silently. This needs no credentials: it initializes the CLI without a model
// turn and exercises the control requests the bridge relies on.
//
// Opt-in: skipped unless CLAUDE_CLI_CANARY=1 (set by .github/workflows/claude-cli-canary.yml).
// CLAUDE_CLI_CANARY_EXECUTABLE must be an ABSOLUTE path to the real binary: the
// vitest PATH guard (scripts/test-bin-guard/claude) stubs `claude` on PATH.
// Local run: CLAUDE_CLI_CANARY=1 CLAUDE_CLI_CANARY_EXECUTABLE=$(command -v claude) \
//   pnpm exec vitest run plugins/provider-claude-code/src/bridge/claude-cli-canary.test.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { experimental_compareVersions as compareVersions } from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { CLAUDE_MINIMUM_SUPPORTED_VERSION } from "./provider-maintenance.js";
import { idleClaudePrompt, query } from "./claude-cli-query.js";

const enabled = process.env.CLAUDE_CLI_CANARY === "1";
const configDir = enabled ? mkdtempSync(join(tmpdir(), "claude-canary-")) : "";
afterAll(() => {
  if (configDir) rmSync(configDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("claude CLI protocol canary", () => {
  const executable = process.env.CLAUDE_CLI_CANARY_EXECUTABLE?.trim();
  const env: NodeJS.ProcessEnv = { ...process.env, ...(executable ? { ZCC_CLAUDE_CODE_EXECUTABLE: executable } : {}) };

  it("initializes and still answers every control request the bridge uses", async () => {
    expect(executable, "set CLAUDE_CLI_CANARY_EXECUTABLE to an absolute claude path").toMatch(/^(\/|[A-Za-z]:[\\/])/);
    const promptEnd = new AbortController();
    let stderr = "";
    const session = query({
      prompt: idleClaudePrompt(promptEnd.signal),
      options: {
        cwd: configDir, env, persistSession: false,
        settingSources: ["user", "project", "local"],
        pathToClaudeCodeExecutable: executable as string,
        initializeTimeoutMs: 60_000,
        stderr: (chunk) => { stderr += chunk; },
      },
    });
    try {
      const init = await session.initializationResult().catch((error: unknown) => {
        throw new Error(`initialize failed: ${String(error)}\nclaude stderr:\n${stderr.slice(-2000)}`);
      });
      expect(init.claude_code_version, "initialize no longer reports claude_code_version").toEqual(
        expect.any(String),
      );
      expect(
        compareVersions(init.claude_code_version as string, CLAUDE_MINIMUM_SUPPORTED_VERSION),
        `CLI ${init.claude_code_version} is below the supported floor`,
      ).toBeGreaterThanOrEqual(0);
      expect(Array.isArray(init.commands) && init.commands.length > 0, "no slash commands").toBe(true);
      expect(init.capabilities, "capabilities dropped").toEqual(expect.any(Array));
      expect(init.account).toEqual(expect.any(Object));
      // The wire schema tolerates missing optional fields (`.catch`), so check
      // the raw payload keys the bridge reads actually exist.
      expect(init).toHaveProperty("models");
      expect(init).toHaveProperty("current_permission_mode");

      await session.setPermissionMode("plan");
      await session.applyFlagSettings({ permissions: { allow: ["Read"] } });
      expect(await session.getSettings()).toHaveProperty("effective");
    } finally {
      promptEnd.abort();
      session.close();
    }
  }, 90_000);
});
