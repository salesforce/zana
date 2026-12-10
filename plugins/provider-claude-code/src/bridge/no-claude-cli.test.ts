import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Any `claude` spawn goes through this module; it must stay untouched.
const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));
vi.mock("./claude-cli-query.js", async (original) => ({
  ...(await original<typeof import("./claude-cli-query.js")>()),
  query: queryMock,
}));

import { MissingClaudeCliError } from "./missing-cli-error.js";
import { listClaudeCodeBridgeModels } from "./model-list.js";
import {
  getClaudeProviderHealth,
  getClaudeProviderUsage,
} from "./provider-maintenance.js";

// The resolver also checks these fixed install locations; a machine that has
// one cannot model "Claude is not installed".
const wellKnownClaudeInstalled =
  existsSync("/opt/homebrew/bin/claude") || existsSync("/usr/local/bin/claude");

describe.skipIf(wellKnownClaudeInstalled)(
  "a machine without the claude CLI (default harness is another provider)",
  () => {
    let emptyDir: string;

    beforeEach(() => {
      queryMock.mockReset();
      emptyDir = mkdtempSync(path.join(tmpdir(), "zcc-no-claude-"));
      vi.stubEnv("PATH", emptyDir);
      vi.stubEnv("Path", emptyDir);
      vi.stubEnv("HOME", emptyDir);
      vi.stubEnv("USERPROFILE", emptyDir);
      vi.stubEnv("APPDATA", emptyDir);
      vi.stubEnv("ProgramFiles", emptyDir);
      vi.stubEnv("ZCC_CLAUDE_CODE_EXECUTABLE", undefined);
      vi.stubEnv("BB_CLAUDE_CODE_EXECUTABLE", undefined);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(emptyDir, { recursive: true, force: true });
    });

    it("reports not_installed health without spawning or probing claude", async () => {
      await expect(getClaudeProviderHealth()).resolves.toMatchObject({
        supported: true,
        health: { status: "not_installed", statusMessage: null },
      });
      expect(queryMock).not.toHaveBeenCalled();
    });

    it("reports not_installed usage without spawning claude", async () => {
      await expect(getClaudeProviderUsage()).resolves.toEqual({
        supported: true,
        usage: { status: "not_installed" },
      });
      expect(queryMock).not.toHaveBeenCalled();
    });

    it("answers a model catalog request with the typed missing-CLI error, without spawning", async () => {
      await expect(listClaudeCodeBridgeModels(process.env)).rejects.toBeInstanceOf(
        MissingClaudeCliError,
      );
      expect(queryMock).not.toHaveBeenCalled();
    });
  },
);
