import { mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createHarness } from "@zana-ai/zcc-plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";

let home: string;
let root: string;
let mirror: string;
let harness: ReturnType<typeof createHarness>;
const threadId = "mirror-fixture";
const options = {
  permissionMode: "accept-edits", permissionScope: "workspace",
  approvalReviewer: "user", permissionEscalation: "ask",
} as const;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "codex-mirror-bridge-")));
  const data = join(home, ".zcc");
  root = join(data, "runtime-skill-snapshots", "1-" + "f".repeat(36), "a".repeat(64), "0");
  mirror = join(home, ".agents", "skills", "plugin-fixture-notes");
  for (const folder of [mirror, join(root, "notes")]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "---\nname: notes\ndescription: Notes\n---\nTest");
  }
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("ZCC_DATA_DIR", data);
  const script = join(home, "fixture.mjs");
  writeFileSync(script, `
    import { appendFileSync, readFileSync } from "node:fs";
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      appendFileSync(${JSON.stringify(join(home, "calls.jsonl"))}, JSON.stringify({ method, params }) + "\\n");
      const result = method === "config/read"
        ? { config: JSON.parse(readFileSync(${JSON.stringify(join(home, "config.json"))}, "utf8")) }
        : method.startsWith("thread/") ? { thread: { id: "fixture" } } : {};
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }
  `);
  vi.stubEnv("ZCC_CODEX_BRIDGE_APP_SERVER_COMMAND", process.execPath);
  vi.stubEnv("ZCC_CODEX_BRIDGE_APP_SERVER_ARGS", JSON.stringify([script]));
  harness = createHarness(handleLine);
  harness.sendRequest(1, "skills/configure", { roots: [{ id: "injected-0:codex", path: root, skills: [] }] });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();
});

afterEach(async () => {
  harness.sendRequest(3, "thread/stop", {
    threadId, providerThreadId: "fixture", intent: "release", activeTurnId: null,
  });
  await harness.waitForResponse(3);
  harness.sendRequest(4, "skills/configure", { roots: [] });
  await harness.waitForResponse(4);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it.each([
  ["thread/start", false],
  ["thread/start", true],
  ["thread/resume", false],
  ["thread/fork", false],
] as const)("respects the active catalog for %s with existing rules %s", async (method, hasRule) => {
  writeFileSync(join(home, "config.json"), JSON.stringify(
    hasRule ? { skills: { config: [{ path: "native", enabled: false }] } } : {},
  ));
  harness.sendRequest(2, method, {
    threadId, cwd: home, instructionMode: "append", options,
    ...(method === "thread/resume" ? { providerThreadId: "fixture" } : {}),
    ...(method === "thread/fork" ? { sourceProviderThreadId: "parent" } : {}),
  });
  expect((await harness.waitForResponse(2)).error).toBeUndefined();
  const calls = readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(calls.find(c => c.method === "skills/extraRoots/set")?.params.extraRoots).toEqual([root]);
  expect(calls.filter(c => c.method === "config/read")).toHaveLength(method === "thread/start" ? 1 : 0);
  const construction = calls.find(c => c.method === method);
  expect(construction).toBeDefined();
  expect(construction.params.config?.["skills.config"]).toEqual(
    method === "thread/start" && !hasRule ? [{ path: join(mirror, "SKILL.md"), enabled: false }] : undefined,
  );
});
