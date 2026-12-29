import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  commandOutput,
  compareVersions,
  formatCommand,
  installationVerification,
  npmGlobalInstallCommand,
  npmGlobalInstallSource,
  versionFrom,
} from "./provider-maintenance-kit.js";

describe("provider maintenance kit", () => {
  it("keeps npm warnings out of JSON and rejects failed probes", async () => {
    const script = 'console.log(JSON.stringify({latest:"1.2.3"})); console.error("npm warn")';
    expect(await commandOutput(process.execPath, ["-e", script])).toBe('{"latest":"1.2.3"}');
    expect(await commandOutput(process.execPath, ["-e", script + "; process.exit(1)"])).toBeNull();
  });

  it("preserves diagnostic output when stdout is empty", async () => {
    expect(await commandOutput(process.execPath, ["-e", 'console.error("tool v1.2.3")'])).toBe("tool v1.2.3");
  });

  it("compares the numeric core of CLI versions, prerelease below release", () => {
    expect(compareVersions("0.135.9", "0.136.0")).toBeLessThan(0);
    expect(compareVersions("0.136.0-beta.1", "0.136.0")).toBeLessThan(0);
    expect(compareVersions("0.136.0", "0.136.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.136.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("not-a-version", "0.0.1")).toBeLessThan(0);
  });

  it("reads the version out of a CLI banner", () => {
    expect(versionFrom("codex-cli 0.150.0")).toBe("0.150.0");
    expect(versionFrom("v2.1.0-beta.3\n")).toBe("2.1.0-beta.3");
    expect(versionFrom("no version here")).toBeNull();
    expect(versionFrom(null)).toBeNull();
  });

  it("quotes only the arguments a shell would mangle", () => {
    expect(
      formatCommand("npm", ["install", "-g", "@openai/codex@latest"]),
    ).toBe("npm install -g @openai/codex@latest");
    expect(formatCommand("sh", ["-c", "echo 'hi' && ls"])).toBe(
      "sh -c 'echo '\\''hi'\\'' && ls'",
    );
  });


  it("pins a global npm install to latest, or the requested dist-tag", () => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    expect(npmGlobalInstallCommand("@anthropic-ai/claude-code")).toEqual({
      command: npm,
      args: ["install", "-g", "@anthropic-ai/claude-code@latest"],
      displayCommand: `${npm} install -g @anthropic-ai/claude-code@latest`,
    });
    expect(
      npmGlobalInstallCommand("@anthropic-ai/claude-code", "stable"),
    ).toEqual({
      command: npm,
      args: ["install", "-g", "@anthropic-ai/claude-code@stable"],
      displayCommand: `${npm} install -g @anthropic-ai/claude-code@stable`,
    });
  });

  it("attributes an executable inside npm's global bin to npm", () => {
    const npmBin = path.join(path.sep, "usr", "local", "bin");
    expect(
      npmGlobalInstallSource({
        installed: true,
        executablePath: path.join(npmBin, "codex"),
        npmBin,
      }),
    ).toBe("npmGlobal");
    expect(
      npmGlobalInstallSource({
        installed: true,
        executablePath: path.join(path.sep, "opt", "homebrew", "bin", "codex"),
        npmBin,
      }),
    ).toBe("external");
    expect(
      npmGlobalInstallSource({ installed: true, executablePath: null, npmBin }),
    ).toBe("external");
    expect(
      npmGlobalInstallSource({
        installed: false,
        executablePath: null,
        npmBin: null,
      }),
    ).toBe("notInstalled");
  });

  it("verifies an update against the latest version, or a change when the registry was unreachable", () => {
    expect(
      installationVerification(
        { currentVersion: "1.0.0", latestVersion: "1.1.0" },
        "update",
      ),
    ).toEqual({ kind: "version_at_least", version: "1.1.0" });
    expect(
      installationVerification(
        { currentVersion: "1.0.0", latestVersion: null },
        "update",
      ),
    ).toEqual({ kind: "version_changed", previousVersion: "1.0.0" });
    expect(
      installationVerification(
        { currentVersion: null, latestVersion: null },
        "install",
      ),
    ).toEqual({ kind: "installed" });
  });
});
