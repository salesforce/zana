import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { collectTestPluginApp } from "@zana-ai/zcc-plugin-sdk/testing/app";
import { createFakePluginHost } from "@zana-ai/zcc-plugin-sdk/testing";
import { derivePluginId } from "@zana-ai/zcc-domain";
import app from "../app.js";
import plugin, { reviewSignal } from "../server.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
describe("github plugin", () => {
  it("derives a stable id and registers a nav panel", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(derivePluginId(pkg.name)).toBe("github");
    const set = collectTestPluginApp(app, "github");
    expect(set.navPanels[0]?.title).toBe("GitHub");
  });

  it("declares the gh variables its worker needs, and no Zana credential", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.zcc.extra.serverEnv).toEqual(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST", "GH_CONFIG_DIR"]);
  });

  it("registers issue and PR mention providers", async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: "github" });
    // Force the fallback path deterministically: never spawn the real `gh` CLI
    // (a real subprocess flakes under full-suite parallel load, timing out).
    await plugin(zcc, {
      ghJson: async () => {
        throw new Error("gh offline");
      }
    });
    expect(harness.mentionProviders.map((row) => row.id)).toEqual(["issue", "pr"]);
    harness.setSettings({ repo: "acme/app" });
    await expect(harness.mentionProviders[0]!.search({ query: "12" })).resolves.toEqual([
      { id: "acme/app#12", label: "Issue acme/app#12", insertText: "@acme/app#12" }
    ]);
    await expect(harness.mentionProviders[0]!.resolve("acme/app#12")).resolves.toMatchObject({
      context: expect.stringContaining("acme/app#12")
    });
  });
});

describe("github review starter", () => {
  it("counts review requests and marks them as needing attention", async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: "github" });
    const calls: unknown[][] = [];
    await plugin(zcc, {
      ghJson: async (...args: unknown[]) => {
        calls.push(args);
        return [{ number: 1 }, { number: 2 }];
      }
    });
    const starter = harness.starters.find((row) => row.id === "reviews")!;
    expect(starter).toMatchObject({ title: "Catch up on my reviews", sources: ["GitHub"], icon: "GitPullRequest" });
    const abort = new AbortController();
    await expect(starter.signal!({ projectId: null, signal: abort.signal })).resolves.toEqual({
      value: "2", label: "reviews waiting on you", attention: true
    });
    expect(calls[0]![0]).toEqual(expect.arrayContaining(["search", "prs", "--review-requested=@me", "--state=open"]));
    expect(calls[0]![2]).toBe(abort.signal);
  });

  it("formats empty, single and capped queues", () => {
    expect(reviewSignal([])).toEqual({ value: "0", label: "reviews waiting on you" });
    expect(reviewSignal([{}])).toEqual({ value: "1", label: "review waiting on you", attention: true });
    expect(reviewSignal(Array.from({ length: 100 }, () => ({})))?.value).toBe("100+");
    expect(reviewSignal({ error: "x" })).toBeNull();
  });
});
