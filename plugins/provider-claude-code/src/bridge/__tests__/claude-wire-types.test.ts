import { describe, expect, it } from "vitest";
import {
  claudeGetSettingsResponseSchema,
  claudeInitializeResponseSchema,
} from "../claude-wire-types.js";

describe("claudeInitializeResponseSchema fallbacks", () => {
  it("defaults models and account when the CLI omits them", () => {
    const parsed = claudeInitializeResponseSchema.parse({});
    expect(parsed.models).toEqual([]);
    expect(parsed.account).toEqual({});
  });

  it("drops malformed model rows and keeps valid ones", () => {
    const parsed = claudeInitializeResponseSchema.parse({
      models: [null, 42, { value: "sonnet", displayName: "Sonnet" }],
    });
    expect(parsed.models.every((row) => row !== null)).toBe(true);
    expect(parsed.models.length).toBeLessThan(3);
  });

  it("falls back to an empty account for a malformed account payload", () => {
    const parsed = claudeInitializeResponseSchema.parse({ account: "nope" });
    expect(parsed.account).toEqual({});
  });
});

describe("claudeGetSettingsResponseSchema fallbacks", () => {
  it("defaults effective settings when absent", () => {
    expect(claudeGetSettingsResponseSchema.parse({}).effective).toEqual({});
  });

  it("defaults effective settings when malformed", () => {
    expect(claudeGetSettingsResponseSchema.parse({ effective: 7 }).effective).toEqual({});
  });

  it("keeps apiKeyHelper and env when valid and drops invalid ones", () => {
    const ok = claudeGetSettingsResponseSchema.parse({
      effective: { apiKeyHelper: "helper.sh", env: { A: "1" } },
    });
    expect(ok.effective.apiKeyHelper).toBe("helper.sh");
    expect(ok.effective.env).toEqual({ A: "1" });
    const bad = claudeGetSettingsResponseSchema.parse({
      effective: { apiKeyHelper: 5, env: { A: 1 } },
    });
    expect(bad.effective.apiKeyHelper).toBeUndefined();
    expect(bad.effective.env).toBeUndefined();
  });
});
