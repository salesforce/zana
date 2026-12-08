import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CMD_COMMAND_LINE_LIMIT,
  cmdExeLaunch,
  isWindowsBatchFile,
  resolveClaudeLaunch,
} from "../windows-claude-launch.js";

// Win32 behaviour runs here against shim fixtures in a temp dir with the
// platform injected; nothing in this file starts a process.
let shimDir: string;
const win32 = { platform: "win32" as const };
const packageDir = () => path.join(shimDir, "node_modules", "@anthropic-ai", "claude-code");

function writeShim(name: string, body: string): string {
  const file = path.join(shimDir, name);
  writeFileSync(file, body);
  return file;
}

function writeFile(file: string, executable = false): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "");
  if (executable) chmodSync(file, 0o755);
  return file;
}

const NATIVE_SHIM = [
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0",
  '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
].join("\r\n");
const NODE_SHIM = [
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
].join("\r\n");

beforeEach(() => {
  shimDir = mkdtempSync(path.join(tmpdir(), "zcc-win-shim-"));
});

afterEach(() => {
  rmSync(shimDir, { recursive: true, force: true });
});

describe("resolveClaudeLaunch", () => {
  it("is identity off win32 and for a non-batch command", () => {
    const shim = writeShim("claude.cmd", NATIVE_SHIM);
    expect(resolveClaudeLaunch(shim, ["-p"], { platform: "darwin" })).toEqual({ command: shim, args: ["-p"] });
    expect(resolveClaudeLaunch("C:\\bin\\claude.exe", ["-p"], win32)).toEqual({ command: "C:\\bin\\claude.exe", args: ["-p"] });
    expect(isWindowsBatchFile("X:\\a\\CLAUDE.BAT")).toBe(true);
  });

  it("runs the native build's claude.exe directly", () => {
    const exe = writeFile(path.join(packageDir(), "bin", "claude.exe"), true);
    const shim = writeShim("claude.cmd", NATIVE_SHIM);
    expect(resolveClaudeLaunch(shim, ["--verbose"], win32)).toEqual({ command: exe, args: ["--verbose"] });
  });

  it("runs the Node build as node.exe cli.js, preferring the shim folder's node", () => {
    const script = writeFile(path.join(packageDir(), "cli.js"));
    const shim = writeShim("claude.cmd", NODE_SHIM);
    const pathNode = writeFile(path.join(shimDir, "path-bin", "node.exe"));
    const env = { PATH: `;${path.join(shimDir, "empty")};${path.dirname(pathNode)}` };
    expect(resolveClaudeLaunch(shim, ["-p"], { ...win32, env })).toEqual({ command: pathNode, args: [script, "-p"] });
    const localNode = writeFile(path.join(shimDir, "node.exe"));
    expect(resolveClaudeLaunch(shim, ["-p"], { ...win32, env: { Path: path.dirname(pathNode) } }))
      .toEqual({ command: localNode, args: [script, "-p"] });
  });

  it("falls back to cmd.exe when the shim's program cannot be resolved", () => {
    writeFile(path.join(packageDir(), "cli.js"));
    const shim = writeShim("claude.cmd", NODE_SHIM);
    const launch = resolveClaudeLaunch(shim, ["--name", "a b"], { ...win32, env: { ComSpec: "C:\\Windows\\system32\\cmd.exe" } });
    expect(launch).toEqual({
      command: "C:\\Windows\\system32\\cmd.exe",
      args: ["/d", "/s", "/c", `""${shim}" "--name" "a b""`],
      windowsVerbatimArguments: true,
    });
    const custom = writeShim("custom.bat", "@echo off\r\nsomething %*\r\n");
    expect(resolveClaudeLaunch(custom, [], { ...win32, env: {} }).args.at(-1)).toBe(`""${custom}""`);
  });
});

describe("cmdExeLaunch", () => {
  it("doubles trailing backslashes and finds cmd.exe under SystemRoot", () => {
    expect(cmdExeLaunch("C:\\x\\claude.cmd", ["--add-dir", "C:\\dir\\"], { SystemRoot: "C:\\Windows" })).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", '""C:\\x\\claude.cmd" "--add-dir" "C:\\dir\\\\""'],
      windowsVerbatimArguments: true,
    });
    expect(cmdExeLaunch("C:\\x\\claude.cmd", [], {}).command).toBe("cmd.exe");
  });

  it.each(["50%", "wow!", 'say "hi"', "two\nlines"])("refuses an argument cmd.exe would rewrite: %j", (arg) => {
    expect(() => cmdExeLaunch("C:\\x\\claude.cmd", ["--name", arg], {})).toThrow(/ZCC_CLAUDE_CODE_EXECUTABLE/u);
  });

  it("refuses a command line over the cmd.exe limit", () => {
    expect(() => cmdExeLaunch("C:\\x\\claude.cmd", ["x".repeat(CMD_COMMAND_LINE_LIMIT)], {}))
      .toThrow(`over the cmd.exe limit of ${CMD_COMMAND_LINE_LIMIT}`);
    expect(() => cmdExeLaunch("C:\\x\\claude.cmd", ["x".repeat(CMD_COMMAND_LINE_LIMIT - 60)], {})).not.toThrow();
  });
});
