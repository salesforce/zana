import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
  hosts: [] as unknown[],
  outcome: null as null | { launch: { command: string; args: string[]; env: Record<string, string> } } | { fallbackReason: string },
}));

// No real process starts: cross-spawn is replaced by a fake child.
vi.mock("cross-spawn", () => ({
  default: (command: string, args: string[], options: Record<string, unknown>) => {
    hoisted.calls.push({ command, args, options });
    return Object.assign(new EventEmitter(), { pid: undefined, spawnfile: command, kill: () => true });
  },
}));
vi.mock("../src/cursor-agent-launch.js", () => ({
  resolveCursorAgentLaunchOutcome: (_c: string, _a: string[], host: unknown) => { hoisted.hosts.push(host); return hoisted.outcome; },
}));

const { spawnPortableProcess } = await import("../src/index.js");

afterEach(() => {
  hoisted.calls.length = 0;
  hoisted.outcome = null;
  hoisted.hosts.length = 0;
  vi.restoreAllMocks();
});

it("spawns the resolved node entry with the wrapper's environment merged over the caller's", () => {
  hoisted.outcome = { launch: { command: "node.exe", args: ["index.js", "acp"], env: { CURSOR_INVOKED_AS: "cursor-agent.cmd" } } };
  spawnPortableProcess({ command: "cursor-agent", args: ["acp"], env: { KEEP: "1" }, stdio: "ignore" });
  expect(hoisted.calls[0]).toMatchObject({
    command: "node.exe",
    args: ["index.js", "acp"],
    options: { env: { KEEP: "1", CURSOR_INVOKED_AS: "cursor-agent.cmd" } },
  });
});

it("inherits process.env for the merge when the caller passes none", () => {
  hoisted.outcome = { launch: { command: "node.exe", args: ["index.js"], env: { CURSOR_INVOKED_AS: "x" } } };
  spawnPortableProcess({ command: "cursor-agent", args: [], stdio: "ignore" });
  const env = hoisted.calls[0]!.options.env as Record<string, string>;
  expect(env.CURSOR_INVOKED_AS).toBe("x");
  expect(env.PATH ?? env.Path).toBe(process.env.PATH ?? process.env.Path);
});

it("keeps the requested command, args and env when nothing resolves", () => {
  spawnPortableProcess({ command: "cursor-agent", args: ["acp"], env: { KEEP: "1" }, stdio: "ignore" });
  expect(hoisted.calls[0]).toMatchObject({ command: "cursor-agent", args: ["acp"], options: { env: { KEEP: "1" } } });
  spawnPortableProcess({ command: "cursor-agent", args: ["acp"], stdio: "ignore" });
  expect(hoisted.calls[1]!.options.env).toBeUndefined();
});

it("warns once, with the reason, when a Cursor command keeps the wrapper", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  hoisted.outcome = { fallbackReason: "the wrapper is not on PATH" };
  spawnPortableProcess({ command: "cursor-agent", args: ["acp"], stdio: "ignore" });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain("the wrapper is not on PATH");
  expect(hoisted.calls[0]).toMatchObject({ command: "cursor-agent", args: ["acp"] });
});

it("does not warn when the node entry is used or the command is not Cursor's", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  hoisted.outcome = { launch: { command: "node.exe", args: ["index.js"], env: {} } };
  spawnPortableProcess({ command: "cursor-agent", args: [], stdio: "ignore" });
  hoisted.outcome = null;
  spawnPortableProcess({ command: "other", args: [], stdio: "ignore" });
  expect(warn).not.toHaveBeenCalled();
});

it("hands the resolver the spawn's working directory and env", () => {
  spawnPortableProcess({ command: "cursor-agent", args: [], cwd: "C:\\work", env: { KEEP: "1" }, stdio: "ignore" });
  spawnPortableProcess({ command: "cursor-agent", args: [], stdio: "ignore" });
  expect(hoisted.hosts[0]).toEqual({ cwd: "C:\\work", env: { KEEP: "1" } });
  expect(hoisted.hosts[1]).toEqual({ cwd: process.cwd() });
});
