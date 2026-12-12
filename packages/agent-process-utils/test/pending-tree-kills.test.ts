import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { stopWindowsProcessTree, waitForProcessTreeKills } from "../src/index.js";

// Fake taskkill handles with made-up PIDs: nothing here reaches a real taskkill.
const FAKE_PID = 4_000_001;

function fakeTaskkill(): ChildProcess & { finish(code: number): void } {
  const emitter = new EventEmitter() as ChildProcess & { finish(code: number): void };
  emitter.kill = vi.fn(() => true);
  emitter.finish = (code: number) => { emitter.emit("exit", code); };
  return emitter;
}

function startStop(taskkill: ChildProcess): void {
  stopWindowsProcessTree(FAKE_PID, () => {}, {
    spawnTaskkill: () => taskkill,
    log: () => {},
    protectedPids: () => [],
  });
}

describe("waitForProcessTreeKills", () => {
  it("resolves at once with 0 when no tree kill is running", async () => {
    await expect(waitForProcessTreeKills(50)).resolves.toBe(0);
  });

  it("waits for a running taskkill and reports 0 once it finished", async () => {
    const taskkill = fakeTaskkill();
    startStop(taskkill);
    let settled = false;
    const waiting = waitForProcessTreeKills(5_000).then((left) => { settled = true; return left; });
    await Promise.resolve();
    expect(settled).toBe(false);
    taskkill.finish(0);
    await expect(waiting).resolves.toBe(0);
  });

  it("gives up after the timeout and reports how many are still running", async () => {
    vi.useFakeTimers();
    try {
      const taskkill = fakeTaskkill();
      startStop(taskkill);
      const waiting = waitForProcessTreeKills(100);
      await vi.advanceTimersByTimeAsync(100);
      await expect(waiting).resolves.toBe(1);
      taskkill.finish(128);
      await expect(waitForProcessTreeKills(100)).resolves.toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not count a kill whose taskkill could not start", async () => {
    stopWindowsProcessTree(FAKE_PID, () => {}, {
      spawnTaskkill: () => { throw new Error("spawn failed"); },
      log: () => {},
      protectedPids: () => [],
    });
    await expect(waitForProcessTreeKills(50)).resolves.toBe(0);
  });
});
