import { describe, expect, it } from "vitest";
import {
  isMissingClaudeCliMessage,
  missingClaudeCliGuidance,
  MissingClaudeCliError,
  translateMissingClaudeCliCatalogError,
  translateMissingClaudeCliError,
} from "./missing-cli-error.js";

const enoent = Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });

describe("missing Claude CLI translation", () => {
  it("keeps session-start guidance as a plain Error", () => {
    const translated = translateMissingClaudeCliError(new MissingClaudeCliError(enoent));
    expect(translated).toBeInstanceOf(Error);
    expect(translated).not.toBeInstanceOf(MissingClaudeCliError);
    expect((translated as Error).message).toContain("could not find the Claude Code CLI");
  });

  it("marks catalog failures with MissingClaudeCliError", () => {
    const missing = new MissingClaudeCliError(enoent);
    expect(translateMissingClaudeCliCatalogError(missing)).toBe(missing);
    const plain = new Error(missingClaudeCliGuidance());
    const translated = translateMissingClaudeCliCatalogError(plain);
    expect(translated).toBeInstanceOf(MissingClaudeCliError);
    expect((translated as Error).cause).toBe(plain);
  });

  it("leaves unrelated failures unmarked", () => {
    const cause = new Error("Claude Code process exited with code 1");
    expect(translateMissingClaudeCliCatalogError(cause)).toBe(cause);
    expect(translateMissingClaudeCliError(cause)).toBe(cause);
    expect(translateMissingClaudeCliError("text")).toBe("text");
    expect(isMissingClaudeCliMessage(cause.message)).toBe(false);
  });
});
