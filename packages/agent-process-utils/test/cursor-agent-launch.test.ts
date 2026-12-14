import { describe, expect, it } from "vitest";
import { resolveCursorAgentLaunch, resolveCursorAgentLaunchOutcome, type CursorAgentLaunchHost } from "../src/cursor-agent-launch.js";

const ROOT = String.raw`C:\Users\me\AppData\Local\cursor-agent`;
const LOCAL_APP_DATA = String.raw`C:\Users\me\AppData\Local`;
const WRAPPER = String.raw`${ROOT}\cursor-agent.cmd`;
const PS1 = String.raw`${ROOT}\cursor-agent.ps1`;
const NEWEST = "2026.04.15-dccdccd";

function fakeHost(
  files: readonly string[],
  versions: readonly string[] = [],
  overrides: Partial<CursorAgentLaunchHost> = {},
): Partial<CursorAgentLaunchHost> {
  const known = new Set(files.map((file) => file.toLowerCase()));
  const versionsDir = String.raw`${ROOT}\versions`.toLowerCase();
  return {
    platform: "win32",
    cwd: String.raw`C:\work`,
    env: { PATH: String.raw`C:\Windows\System32;relative\bin;${ROOT}`, LOCALAPPDATA: LOCAL_APP_DATA },
    isFile: (path) => known.has(path.toLowerCase()),
    listDirs: (path) => (path.toLowerCase() === versionsDir ? [...versions] : []),
    ...overrides,
  };
}

// String.raw keeps "\$" literal, so a name cannot be interpolated after a backslash.
const versionDir = (name: string) => [ROOT, "versions", name].join("\\");
const version = (name: string) => [`${versionDir(name)}\\node.exe`, `${versionDir(name)}\\index.js`];

describe("resolveCursorAgentLaunch", () => {
  it("runs the newest version's node.exe and index.js with the wrapper's environment", () => {
    const host = fakeHost(
      [WRAPPER, PS1, ...version(NEWEST), ...version("2025.12.9-abc123")],
      ["2025.12.9-abc123", NEWEST, "lib", "2026.04-xyz"],
    );
    expect(resolveCursorAgentLaunch("cursor-agent", ["acp", "--x"], host)).toEqual({
      command: `${versionDir(NEWEST)}\\node.exe`,
      args: [`${versionDir(NEWEST)}\\index.js`, "acp", "--x"],
      env: {
        CURSOR_INVOKED_AS: "cursor-agent.cmd",
        NODE_COMPILE_CACHE: String.raw`${LOCAL_APP_DATA}\cursor-compile-cache`,
      },
    });
  });

  it("compares versions as dates, not text, and skips a newest folder that lacks node", () => {
    const host = fakeHost(
      [WRAPPER, PS1, ...version("2026.4.9-aaa"), String.raw`${ROOT}\versions\2026.10.1-bbb\index.js`],
      ["2026.10.1-bbb", "2026.4.9-aaa"],
    );
    expect(resolveCursorAgentLaunch("cursor-agent", [], host)?.command).toBe(
      String.raw`${ROOT}\versions\2026.4.9-aaa\node.exe`,
    );
    const both = fakeHost(
      [WRAPPER, PS1, ...version("2026.4.9-aaa"), ...version("2026.10.1-bbb")],
      ["2026.4.9-aaa", "2026.10.1-bbb"],
    );
    expect(resolveCursorAgentLaunch("cursor-agent", [], both)?.command).toBe(
      String.raw`${ROOT}\versions\2026.10.1-bbb\node.exe`,
    );
  });

  it("breaks a same-date tie by name so the pick does not depend on listing order", () => {
    const files = [WRAPPER, PS1, ...version("2026.4.9-aaa"), ...version("2026.4.9-bbb")];
    const forward = fakeHost(files, ["2026.4.9-aaa", "2026.4.9-bbb"]);
    const reverse = fakeHost(files, ["2026.4.9-bbb", "2026.4.9-aaa"]);
    expect(resolveCursorAgentLaunch("cursor-agent", [], forward)?.command).toBe(
      resolveCursorAgentLaunch("cursor-agent", [], reverse)?.command,
    );
  });

  it("prefers a node.exe next to the script, as the wrapper does", () => {
    const host = fakeHost(
      [WRAPPER, PS1, String.raw`${ROOT}\node.exe`, String.raw`${ROOT}\index.js`, ...version(NEWEST)],
      [NEWEST],
    );
    expect(resolveCursorAgentLaunch("cursor-agent", ["acp"], host)?.args).toEqual([String.raw`${ROOT}\index.js`, "acp"]);
  });

  it("keeps a configured NODE_COMPILE_CACHE and omits the default without LOCALAPPDATA", () => {
    const files = [WRAPPER, PS1, ...version(NEWEST)];
    const withCache = fakeHost(files, [NEWEST], { env: { PATH: ROOT, NODE_COMPILE_CACHE: "D:\\cache" } });
    expect(resolveCursorAgentLaunch("cursor-agent", [], withCache)?.env).toEqual({ CURSOR_INVOKED_AS: "cursor-agent.cmd" });
    const noLocal = fakeHost(files, [NEWEST], { env: { PATH: ROOT } });
    expect(resolveCursorAgentLaunch("cursor-agent", [], noLocal)?.env).toEqual({ CURSOR_INVOKED_AS: "cursor-agent.cmd" });
  });

  it("accepts an absolute path with or without .cmd and the agent alias", () => {
    const host = fakeHost([WRAPPER, PS1, ...version(NEWEST)], [NEWEST]);
    expect(resolveCursorAgentLaunch(WRAPPER, [], host)).not.toBeNull();
    expect(resolveCursorAgentLaunch(String.raw`${ROOT}\cursor-agent`, [], host)).not.toBeNull();
    const alias = fakeHost([String.raw`${ROOT}\agent.cmd`, PS1, ...version(NEWEST)], [NEWEST]);
    expect(resolveCursorAgentLaunch("agent", [], alias)?.env.CURSOR_INVOKED_AS).toBe("agent.cmd");
  });

  it("falls back to the wrapper (null) when the layout is not what it expects", () => {
    const good = [WRAPPER, PS1, ...version(NEWEST)];
    const versions = [NEWEST];
    expect(resolveCursorAgentLaunch("cursor-agent", [], fakeHost([PS1, ...version(NEWEST)], versions))).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent", [], fakeHost([WRAPPER, ...version(NEWEST)], versions))).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent", [], fakeHost([WRAPPER, PS1], versions))).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent", [], fakeHost([WRAPPER, PS1], []))).toBeNull();
    expect(resolveCursorAgentLaunch("other-tool", [], fakeHost(good, versions))).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent.exe", [], fakeHost(good, versions))).toBeNull();
    expect(resolveCursorAgentLaunch(String.raw`bin\cursor-agent`, [], fakeHost(good, versions))).toBeNull();
    expect(resolveCursorAgentLaunch(String.raw`C:\gone\cursor-agent.cmd`, [], fakeHost(good, versions))).toBeNull();
  });

  it("ignores relative PATH entries and reads Path when PATH is absent", () => {
    const files = [String.raw`relative\cursor-agent.cmd`, WRAPPER, PS1, ...version(NEWEST)];
    const relativeOnly = fakeHost(files, [NEWEST], { env: { PATH: "relative;" } });
    expect(resolveCursorAgentLaunch("cursor-agent", [], relativeOnly)).toBeNull();
    const mixedCase = fakeHost(files, [NEWEST], { env: { Path: ROOT } });
    expect(resolveCursorAgentLaunch("cursor-agent", [], mixedCase)).not.toBeNull();
    const noPath = fakeHost(files, [NEWEST], { env: {} });
    expect(resolveCursorAgentLaunch("cursor-agent", [], noPath)).toBeNull();
  });

  it("is unchanged off Windows", () => {
    const host = fakeHost([WRAPPER, PS1, ...version(NEWEST)], [NEWEST], { platform: "linux" });
    expect(resolveCursorAgentLaunch("cursor-agent", ["acp"], host)).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent", ["acp"], { platform: "darwin" })).toBeNull();
  });

  it("reads the real filesystem by default (a missing layout falls back)", () => {
    const missing = String.raw`C:\definitely\not\here`;
    expect(resolveCursorAgentLaunch(String.raw`${missing}\cursor-agent.cmd`, [], { platform: "win32" })).toBeNull();
    expect(resolveCursorAgentLaunch("cursor-agent", [], { platform: "win32", env: { PATH: missing } })).toBeNull();
  });
});

describe("command resolution follows cmd.exe and cross-spawn", () => {
  const good = [WRAPPER, PS1, ...version(NEWEST)];
  const EARLIER = String.raw`C:\Tools`;
  const reason = (command: string, host: Partial<CursorAgentLaunchHost>) => {
    const outcome = resolveCursorAgentLaunchOutcome(command, [], host);
    return outcome !== null && "fallbackReason" in outcome ? outcome.fallbackReason : outcome;
  };
  const pathOf = (...dirs: string[]) => ({ PATH: dirs.join(";"), LOCALAPPDATA: LOCAL_APP_DATA });
  const MESSAGE = "the command resolves to a file other than the Cursor .cmd wrapper";

  it("keeps an earlier PATH directory's cursor-agent.exe or .bat instead of a later install", () => {
    for (const earlier of ["cursor-agent.exe", "cursor-agent.bat", "cursor-agent.com", "agent.exe"]) {
      const host = fakeHost([...good, `${EARLIER}\\${earlier}`], [NEWEST], { env: pathOf(EARLIER, ROOT) });
      expect(reason(earlier.startsWith("agent") ? "agent" : "cursor-agent", host)).toBe(MESSAGE);
    }
  });

  it("uses the Cursor install when the earlier directory has no match", () => {
    const host = fakeHost([...good, String.raw`${EARLIER}\unrelated.exe`], [NEWEST], { env: pathOf(EARLIER, ROOT) });
    expect(resolveCursorAgentLaunch("cursor-agent", [], host)).not.toBeNull();
  });

  it("orders extensions by PATHEXT within one directory", () => {
    const withExe = fakeHost([...good, String.raw`${ROOT}\cursor-agent.exe`], [NEWEST]);
    expect(reason("cursor-agent", withExe)).toBe(MESSAGE);
    const cmdFirst = fakeHost([...good, String.raw`${ROOT}\cursor-agent.exe`], [NEWEST], {
      env: { ...pathOf(ROOT), PATHEXT: ".CMD;.EXE" },
    });
    expect(resolveCursorAgentLaunch("cursor-agent", [], cmdFirst)).not.toBeNull();
    const lowerKey = fakeHost([...good, String.raw`${ROOT}\cursor-agent.exe`], [NEWEST], {
      env: { ...pathOf(ROOT), pathext: ".cmd;.exe" },
    });
    expect(resolveCursorAgentLaunch("cursor-agent", [], lowerKey)).not.toBeNull();
  });

  it("checks the working directory first, and a relative PATH entry against it", () => {
    const cwdExe = fakeHost([...good, String.raw`C:\work\cursor-agent.exe`], [NEWEST], { env: pathOf(ROOT) });
    expect(reason("cursor-agent", cwdExe)).toBe(MESSAGE);
    const cwdCmd = fakeHost([...good, String.raw`C:\work\cursor-agent.cmd`], [NEWEST], { env: pathOf(ROOT) });
    expect(reason("cursor-agent", cwdCmd)).toBe(MESSAGE);
    const relative = fakeHost([...good, String.raw`C:\work\bin\cursor-agent.exe`], [NEWEST], { env: pathOf("bin", ROOT) });
    expect(reason("cursor-agent", relative)).toBe(MESSAGE);
  });

  it("applies PATHEXT to an extensionless absolute command too", () => {
    const host = fakeHost([...good, String.raw`${ROOT}\cursor-agent.exe`], [NEWEST]);
    expect(reason(String.raw`${ROOT}\cursor-agent`, host)).toBe(MESSAGE);
  });
});

describe("resolveCursorAgentLaunchOutcome", () => {
  const good = [WRAPPER, PS1, ...version(NEWEST)];
  const reason = (command: string, host: Partial<CursorAgentLaunchHost>) => {
    const outcome = resolveCursorAgentLaunchOutcome(command, [], host);
    return outcome !== null && "fallbackReason" in outcome ? outcome.fallbackReason : outcome;
  };

  it("names each reason a Cursor command keeps the wrapper", () => {
    expect(reason("cursor-agent", fakeHost(good, [NEWEST], { env: { PATH: "C:\\nowhere" } }))).toBe("the wrapper is not on PATH");
    expect(reason(String.raw`bin\cursor-agent`, fakeHost(good, [NEWEST]))).toBe("the command is a relative path");
    expect(reason(String.raw`C:\gone\cursor-agent.cmd`, fakeHost(good, [NEWEST]))).toBe("the wrapper file does not exist");
    expect(reason("cursor-agent", fakeHost([WRAPPER, ...version(NEWEST)], [NEWEST]))).toBe("cursor-agent.ps1 is not next to the wrapper");
    expect(reason("cursor-agent", fakeHost([WRAPPER, PS1], [NEWEST]))).toBe("no version folder holds node.exe and index.js");
  });

  it("says nothing for other commands and off Windows, and returns the launch when it resolves", () => {
    expect(reason("other-tool", fakeHost(good, [NEWEST]))).toBeNull();
    expect(reason("cursor-agent.exe", fakeHost(good, [NEWEST]))).toBeNull();
    expect(reason("cursor-agent", fakeHost(good, [NEWEST], { platform: "linux" }))).toBeNull();
    const outcome = resolveCursorAgentLaunchOutcome("cursor-agent", ["acp"], fakeHost(good, [NEWEST]));
    expect(outcome !== null && "launch" in outcome ? outcome.launch.args[1] : null).toBe("acp");
  });
});
