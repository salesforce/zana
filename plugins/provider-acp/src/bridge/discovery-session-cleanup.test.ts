import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  DISCOVERY_CLEANUP_MAX_IN_FLIGHT,
  DISCOVERY_CLEANUP_TIMEOUT_MS,
  resetDiscoverySessionCleanupsForTest,
  scheduleDiscoverySessionCleanup,
  stopDiscoverySessionCleanups,
  substituteSessionId,
} from "./discovery-session-cleanup.js";

let dir: string;
let stderr: MockInstance<typeof process.stderr.write>;
const logged = (needle: string): boolean =>
  stderr.mock.calls.some((c) => String(c[0]).includes(needle));

const job = (args: string[], sessionId = "sess-1") => ({
  cleanup: { command: process.execPath, args },
  sessionId,
  cwd: dir,
  env: { ...process.env },
});

async function eventually<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((r) => setImmediate(r));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "acp-cleanup-"));
  resetDiscoverySessionCleanupsForTest();
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  stopDiscoverySessionCleanups();
  resetDiscoverySessionCleanupsForTest();
  vi.useRealTimers();
  stderr.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

describe("substituteSessionId", () => {
  it("replaces the token anywhere in an arg and leaves others alone", () => {
    expect(substituteSessionId(["a", "{sessionId}", "x={sessionId}"], "S")).toEqual(
      ["a", "S", "x=S"],
    );
  });
});

describe("scheduleDiscoverySessionCleanup", () => {
  it("runs the command with the substituted id", async () => {
    const log = join(dir, "log");
    scheduleDiscoverySessionCleanup(
      job([
        "-e",
        "require('fs').writeFileSync(process.argv[1], process.argv[2])",
        log,
        "{sessionId}",
      ]),
    );
    expect(
      await eventually(() => {
        try {
          return readFileSync(log, "utf8") || undefined;
        } catch {
          return undefined;
        }
      }),
    ).toBe("sess-1");
  });

  it("logs once and does not throw on a missing binary", async () => {
    scheduleDiscoverySessionCleanup({
      ...job([]),
      cleanup: { command: join(dir, "nope"), args: ["{sessionId}"] },
    });
    await eventually(() =>
      logged("failed")
        ? true
        : undefined,
    );
  });

  it("logs a non-zero exit", async () => {
    scheduleDiscoverySessionCleanup(job(["-e", "process.exit(3)"]));
    await eventually(() =>
      logged("exited with code 3")
        ? true
        : undefined,
    );
  });

  it("refuses option-shaped or empty session ids", () => {
    scheduleDiscoverySessionCleanup(job(["-e", ""], "--evil"));
    scheduleDiscoverySessionCleanup(job(["-e", ""], ""));
    expect(
      stderr.mock.calls.filter((c) => String(c[0]).includes("skipped")),
    ).toHaveLength(2);
  });

  it("kills a hanging child at the timeout and frees the slot", async () => {
    const pidFile = join(dir, "pid");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    scheduleDiscoverySessionCleanup(
      job([
        "-e",
        "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000)",
        pidFile,
      ]),
    );
    const pid = Number(
      await eventually(() => {
        try {
          return readFileSync(pidFile, "utf8") || undefined;
        } catch {
          return undefined;
        }
      }),
    );
    expect(alive(pid)).toBe(true);
    vi.advanceTimersByTime(DISCOVERY_CLEANUP_TIMEOUT_MS + 1);
    await eventually(() => (alive(pid) ? undefined : true));
    expect(
      logged("timed out"),
    ).toBe(true);
  });

  it("limits concurrency and queues the rest", async () => {
    const hang = ["-e", "setTimeout(() => {}, 120000)"];
    for (let i = 0; i < DISCOVERY_CLEANUP_MAX_IN_FLIGHT + 3; i += 1) {
      scheduleDiscoverySessionCleanup(job(hang, `s${i}`));
    }
    // Overflow beyond the queue cap is dropped with a log, not thrown.
    for (let i = 0; i < 10; i += 1) {
      scheduleDiscoverySessionCleanup(job(hang, `x${i}`));
    }
    expect(
      logged("queue full"),
    ).toBe(true);
  });

  it("ignores new jobs after stop", () => {
    stopDiscoverySessionCleanups();
    scheduleDiscoverySessionCleanup(job(["-e", ""]));
    expect(stderr).not.toHaveBeenCalled();
  });
});
