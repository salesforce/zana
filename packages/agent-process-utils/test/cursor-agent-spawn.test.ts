import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
  launch: null as null | { command: string; args: string[]; env: Record<string, string> },
}));

// No real process starts: cross-spawn is replaced by a fake child.
vi.mock("cross-spawn", () => ({
  default: (command: string, args: string[], options: Record<string, unknown>) => {
    hoisted.calls.push({ command, args, options });
    return Object.assign(new EventEmitter(), { pid: undefined, spawnfile: command, kill: () => true });
  },
}));
vi.mock("../src/cursor-agent-launch.js", () => ({
  resolveCursorAgentLaunch: () => hoisted.launch,
}));

const { spawnPortableProcess } = await import("../src/index.js");

afterEach(() => {
  hoisted.calls.length = 0;
  hoisted.launch = null;
});

it("spawns the resolved node entry with the wrapper's environment merged over the caller's", () => {
  hoisted.launch = { command: "node.exe", args: ["index.js", "acp"], env: { CURSOR_INVOKED_AS: "cursor-agent.cmd" } };
  spawnPortableProcess({ command: "cursor-agent", args: ["acp"], env: { KEEP: "1" }, stdio: "ignore" });
  expect(hoisted.calls[0]).toMatchObject({
    command: "node.exe",
    args: ["index.js", "acp"],
    options: { env: { KEEP: "1", CURSOR_INVOKED_AS: "cursor-agent.cmd" } },
  });
});

it("inherits process.env for the merge when the caller passes none", () => {
  hoisted.launch = { command: "node.exe", args: ["index.js"], env: { CURSOR_INVOKED_AS: "x" } };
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
