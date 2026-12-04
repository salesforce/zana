import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

const child = vi.hoisted(() => ({ current: null as null | (import("node:events").EventEmitter & { stdin: null; stdout: null; stderr: null; kill: () => void }) }));

vi.mock("@zana-ai/zcc-plugin-sdk/provider-bridge", () => ({
  experimental_spawnPortablePipedProcess: () => child.current,
  experimental_readBoundedLines: () => { throw new Error("must not read a missing stdout"); },
  experimental_recordProviderChildIo: () => undefined,
}));

import { createCodexAppServerConnection, CodexAppServerExitedError } from "./app-server-connection.js";

it("tolerates a child without stdio pipes and reports a spawn failure on exit", async () => {
  const emitter = new EventEmitter() as NonNullable<typeof child.current>;
  Object.assign(emitter, { stdin: null, stdout: null, stderr: null, kill: vi.fn() });
  child.current = emitter;
  const exits: Array<{ spawnFailed: boolean; stderrTail: string }> = [];
  const connection = createCodexAppServerConnection({
    command: "codex",
    args: [],
    cwd: process.cwd(),
    env: {},
    recordThreadId: null,
    onNotification() {},
    onRequest() {},
    onExit: (info) => exits.push(info),
  });
  // No stdin: a notification is dropped quietly instead of throwing.
  expect(() => connection.notify("ping")).not.toThrow();
  emitter.emit("error", new Error("spawn codex ENOENT"));
  expect(connection.exited).toBe(true);
  expect(exits).toEqual([expect.objectContaining({ spawnFailed: true, stderrTail: "spawn codex ENOENT" })]);
  await expect(connection.request({ method: "x", resultSchema: { safeParse: () => ({ success: true, data: 1 }) } as never })).rejects.toBeInstanceOf(CodexAppServerExitedError);
});
