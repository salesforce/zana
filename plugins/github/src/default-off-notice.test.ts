import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@zana-ai/zcc-plugin-sdk/testing";
import plugin, { DEFAULT_OFF_NOTICE, DEFAULT_OFF_NOTICE_KEY } from "../server.mjs";

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); };

async function start(opts: { enabled?: boolean; projects?: unknown[]; push?: () => unknown; list?: () => unknown; fake?: ReturnType<typeof createFakePluginHost> } = {}) {
  const push = vi.fn(opts.push ?? (async () => ({ id: "i1" })));
  const list = vi.fn(opts.list ?? (async () => opts.projects ?? [{ id: "p1" }, { id: "p2" }]));
  const fake = opts.fake ?? createFakePluginHost({ pluginId: "github", pushInbox: push as never, listProjects: list as never });
  const logs: string[] = [];
  const log = { debug: () => {}, info: (m: string) => logs.push(m), warn: () => {}, error: () => {} };
  const settings = fake.zcc.settings;
  const define = settings.define.bind(settings);
  (settings as { define: unknown }).define = (d: Record<string, { default?: unknown }>) =>
    define((opts.enabled ? { ...d, machineGitCredentialsEnabled: { ...d.machineGitCredentialsEnabled, default: true } } : d) as never);
  await plugin({ ...fake.zcc, settings, log } as never, { ghJson: async () => [], runGh: async () => "" });
  await settle();
  return { fake, push, list, logs };
}

describe("github default-off notice", () => {
  it("tells the user once, in the first project, and names the real setting label", async () => {
    const first = await start();
    expect(first.push).toHaveBeenCalledOnce();
    expect(first.push).toHaveBeenCalledWith({ projectId: "p1", comments: DEFAULT_OFF_NOTICE });
    expect(DEFAULT_OFF_NOTICE).toContain("Forward the GitHub CLI login to remote machines");
    expect(await first.fake.zcc.storage.kv.get(DEFAULT_OFF_NOTICE_KEY)).toBe(true);
    expect(first.logs.some((l) => /told the user/.test(l))).toBe(true);
  });

  it("does not repeat once shown", async () => {
    const fake = createFakePluginHost({ pluginId: "github" });
    await fake.zcc.storage.kv.set(DEFAULT_OFF_NOTICE_KEY, true);
    const { push, list } = await start({ fake });
    expect(push).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("stays quiet for a user who turned forwarding on", async () => {
    const { push } = await start({ enabled: true });
    expect(push).not.toHaveBeenCalled();
  });

  it("does nothing, and does not mark shown, when there is no project", async () => {
    const { push, fake } = await start({ projects: [] });
    expect(push).not.toHaveBeenCalled();
    expect(await fake.zcc.storage.kv.get(DEFAULT_OFF_NOTICE_KEY)).toBeUndefined();
  });

  it("swallows a failed push, leaves it unmarked and does not retry", async () => {
    const { push, fake, logs } = await start({ push: async () => { throw new Error("inbox down"); } });
    expect(push).toHaveBeenCalledOnce();
    expect(await fake.zcc.storage.kv.get(DEFAULT_OFF_NOTICE_KEY)).toBeUndefined();
    expect(logs.some((l) => l.includes("not delivered: inbox down"))).toBe(true);
  });

  it("swallows an unavailable sdk", async () => {
    const fake = createFakePluginHost({ pluginId: "github" });
    const { logs } = await start({ fake });
    expect(logs.some((l) => l.includes("not delivered"))).toBe(true);
  });
});
