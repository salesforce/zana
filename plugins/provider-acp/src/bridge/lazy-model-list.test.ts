import { describe, expect, it } from "vitest";
import {
  buildBasicModels,
  loadLazyModels,
  parseLazyModelIds,
} from "./lazy-model-list.js";

const node = process.execPath;

describe("lazy model list", () => {
  it("parses one id per line, dropping blanks, noise and duplicates", () => {
    expect(parseLazyModelIds("a/b\n\n  c  \nnot a model\na/b\n")).toEqual([
      "a/b",
      "c",
    ]);
  });

  it("builds basic rows with the first as default", () => {
    const models = buildBasicModels(["x", "y"]);
    expect(models.map((m) => [m.id, m.model, m.displayName, m.isDefault])).toEqual([
      ["x", "x", "x", true],
      ["y", "y", "y", false],
    ]);
    expect(buildBasicModels([])).toEqual([]);
  });

  it("runs the command and returns basic models", async () => {
    const models = await loadLazyModels({
      list: { command: node, args: ["-e", "console.log(process.env.LIST_ID)"] },
      cwd: process.cwd(),
      env: { ...process.env, LIST_ID: "env/model" },
      timeoutMs: 5_000,
    });
    expect(models.map((m) => m.id)).toEqual(["env/model"]);
  });

  it("rejects on non-zero exit, empty output, missing binary, and timeout", async () => {
    const base = { cwd: process.cwd(), env: process.env, timeoutMs: 5_000 };
    await expect(
      loadLazyModels({ ...base, list: { command: node, args: ["-e", "process.exit(2)"] } }),
    ).rejects.toThrow(/failed/u);
    await expect(
      loadLazyModels({ ...base, list: { command: node, args: ["-e", ""] } }),
    ).rejects.toThrow(/printed no models/u);
    await expect(
      loadLazyModels({ ...base, list: { command: "/nonexistent/zana-list", args: [] } }),
    ).rejects.toThrow(/failed/u);
    await expect(
      loadLazyModels({
        ...base,
        timeoutMs: 100,
        list: { command: node, args: ["-e", "setTimeout(() => {}, 5000)"] },
      }),
    ).rejects.toThrow(/failed/u);
  });
});
