import { describe, expect, it } from "vitest";

import {
  DEFAULT_UTF8_LOCALE,
  withDefaultUtf8Locale,
  type ChildEnv,
} from "./default-locale.js";
import { withoutBridgeRuntimeEnv } from "./bridge-runtime-env.js";

// A Finder or Dock launch can hand the app no locale at all, and an agent child
// started that way mangles accented text (#857). The bridge builds its agent
// child env from `process.env`, so it needs the same default the PTY gets.
// The default is only a default: a locale the user set wins.
describe("withDefaultUtf8Locale", () => {
  it("sets the default when no locale is named", () => {
    const env = withDefaultUtf8Locale({ PATH: "/usr/bin" }, "darwin");
    expect(env.LANG).toBe(DEFAULT_UTF8_LOCALE);
  });

  it("names no language", () => {
    expect(DEFAULT_UTF8_LOCALE).toBe("C.UTF-8");
  });

  it("never overrides a LANG the user set, even a non-UTF-8 one", () => {
    const env = withDefaultUtf8Locale(
      { PATH: "/usr/bin", LANG: "de_DE.ISO8859-1" },
      "darwin",
    );
    expect(env.LANG).toBe("de_DE.ISO8859-1");
  });

  it("leaves the locale alone when only LC_CTYPE is set", () => {
    const env = withDefaultUtf8Locale(
      { PATH: "/usr/bin", LC_CTYPE: "fr_FR.UTF-8" },
      "darwin",
    );
    expect(env.LC_CTYPE).toBe("fr_FR.UTF-8");
    expect(env.LANG).toBeUndefined();
  });

  it("leaves the locale alone when only LC_ALL is set", () => {
    const env = withDefaultUtf8Locale(
      { PATH: "/usr/bin", LC_ALL: "C" },
      "linux",
    );
    expect(env.LC_ALL).toBe("C");
    expect(env.LANG).toBeUndefined();
  });

  it("treats an empty or blank LANG as unset, since it names no locale", () => {
    expect(withDefaultUtf8Locale({ LANG: "" }, "darwin").LANG).toBe(
      DEFAULT_UTF8_LOCALE,
    );
    expect(withDefaultUtf8Locale({ LANG: "   " }, "darwin").LANG).toBe(
      DEFAULT_UTF8_LOCALE,
    );
  });

  it("sets no locale on Windows, where a POSIX locale is not verified", () => {
    const env: ChildEnv = { PATH: "C:\\Windows" };
    withDefaultUtf8Locale(env, "win32");
    expect(env.LANG).toBeUndefined();
    expect(env.LC_ALL).toBeUndefined();
    expect(env.LC_CTYPE).toBeUndefined();
  });

  it("does not touch the rest of the environment", () => {
    const env = withDefaultUtf8Locale(
      { PATH: "/usr/bin", HOME: "/home/u", TERM: "xterm" },
      "darwin",
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/u",
      TERM: "xterm",
      LANG: DEFAULT_UTF8_LOCALE,
    });
  });
});

// The bridge must not hand an agent child a locale-less env. This is the
// composition the three env builds in `provider-bridge-acp/src/bridge/bridge.ts`
// use: bridge facts removed, then the default, then per-agent vars on top.
describe("bridge agent child env", () => {
  const build = (envVars: Record<string, string> = {}) => ({
    ...withDefaultUtf8Locale(withoutBridgeRuntimeEnv({ PATH: "/usr/bin" })),
    ...envVars,
  });

  it("gets the default locale when none was inherited", () => {
    expect(build().LANG).toBe(DEFAULT_UTF8_LOCALE);
  });

  it("lets a per-agent LANG win over the default", () => {
    expect(build({ LANG: "ja_JP.UTF-8" }).LANG).toBe("ja_JP.UTF-8");
  });

  it("keeps the bridge facts removed", () => {
    const env = withDefaultUtf8Locale(
      withoutBridgeRuntimeEnv({
        PATH: "/usr/bin",
        ELECTRON_RUN_AS_NODE: "1",
      } as NodeJS.ProcessEnv),
    );
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.LANG).toBe(DEFAULT_UTF8_LOCALE);
  });
});
