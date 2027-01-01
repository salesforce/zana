import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { excludedPluginArgs } from "./plugin-exclusions.js";

describe("host-local Codex plugin exclusions", () => {
  let home: string;
  let dir: string;
  let file: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "codex-plugins-"));
    dir = join(home, ".zcc");
    mkdirSync(dir);
    file = join(dir, "codex-plugin-exclusions.json");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it("only disables exact pairs, preserves other markets and re-reads edits", () => {
    expect(excludedPluginArgs({}, home)).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
    const value = JSON.stringify(["qa-pack@one", "qa-pack@one", "helper_2@two"]);
    writeFileSync(file, value);
    expect(excludedPluginArgs({}, home)).toEqual([
      "-c", "plugins.qa-pack@one.enabled=false", "-c", "plugins.helper_2@two.enabled=false",
    ]);
    expect(readFileSync(file, "utf8")).toBe(value);
    writeFileSync(file, "[]");
    expect(excludedPluginArgs({}, home)).toEqual([]);
  });

  it("respects isolated host roots without using the working directory", () => {
    writeFileSync(file, '["qa@demo"]');
    expect(excludedPluginArgs({ ZCC_DATA_DIR: dir, ZCC_CENTER_DIR: home })).toHaveLength(2);
    expect(excludedPluginArgs({ ZCC_CENTER_DIR: dir })).toHaveLength(2);
    expect(excludedPluginArgs({ ZCC_DATA_DIR: home }, home)).toEqual([]);
    expect(excludedPluginArgs({ ZCC_DATA_DIR: "." }, home)).toEqual([]);
  });

  it.each(["bad json", '["qa@demo","other@x.enabled=true"]', '["*@demo"]', '["qa"]',
    '["bad@name@demo"]', '["x@demo\\n-c"]', JSON.stringify(Array(65).fill("qa@demo")), " ".repeat(8193)])(
    "ignores invalid input without leaking its contents (%#)", raw => {
      writeFileSync(file, raw);
      expect(excludedPluginArgs({}, home)).toEqual([]);
      expect(console.warn).toHaveBeenCalledOnce();
      expect(vi.mocked(console.warn).mock.calls[0]![0]).not.toContain(raw);
    },
  );

  it.skipIf(process.platform === "win32")("does not follow links or read directories", () => {
    const target = join(home, "settings");
    writeFileSync(target, '["qa@demo"]');
    symlinkSync(target, file);
    expect(excludedPluginArgs({}, home)).toEqual([]);
    rmSync(file);
    mkdirSync(file);
    expect(excludedPluginArgs({}, home)).toEqual([]);
  });
});
