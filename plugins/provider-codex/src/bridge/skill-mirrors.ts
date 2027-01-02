import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import { z } from "zod";
import type { CodexAppServerConnection } from "./app-server-connection.js";

const maxBytes = 128 * 1024;
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;

// Do not compare SKILL.md alone when a skill also owns resources or policy files.
async function singleton(dir: string, directory: boolean): Promise<string | undefined> {
  const stream = await opendir(dir);
  try {
    const item = await stream.read();
    if (!item || (directory ? !item.isDirectory() : !item.isFile()) || await stream.read()) return;
    return item.name;
  } finally {
    await stream.close();
  }
}

async function body(dir: string) {
  if (await realpath(dir) !== dir || await singleton(dir, false) !== "SKILL.md") return;
  const file = await open(join(dir, "SKILL.md"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes || stat.nlink !== 1) return;
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== stat.size || (await file.stat()).ctimeMs !== stat.ctimeMs) return;
    return data.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

// Zana's immutable snapshot stays authoritative. Only hide a byte-identical
// plugin-<owner>-<skill> CLI mirror in this Codex session. Never edit user files.
export async function matchingMirrors(
  roots: readonly string[],
  home = homedir(),
  dataDir = process.env.ZCC_DATA_DIR?.trim() || process.env.ZCC_CENTER_DIR?.trim() || join(home, ".zcc"),
): Promise<string[]> {
  if (!roots.length || roots.length > 64 || !isAbsolute(dataDir)) return [];
  const parent = join(dataDir, "runtime-skill-snapshots");
  const shared = join(home, ".agents", "skills");
  const candidates = new Map<string, Buffer>();
  try {
    if (await realpath(shared) !== shared || await realpath(parent) !== parent) return [];
    for (const root of new Set(roots)) {
      const parts = relative(parent, root).split(sep);
      if (parts.length !== 3 || !/^\d+-[a-f0-9-]{36}$/.test(parts[0]!) ||
          !/^[a-f0-9]{64}$/.test(parts[1]!) || !/^\d+$/.test(parts[2]!) || await realpath(root) !== root) continue;
      const name = await singleton(root, true);
      if (!name || !slug.test(name)) continue;
      const data = await body(join(root, name));
      if (!data) continue;
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(data.toString("utf8"))?.[1];
      if (!header || /^disable-model-invocation:/mi.test(header) ||
          /^name:\s*(\S+)\s*$/m.exec(header)?.[1] !== name) continue;
      candidates.set(name, data);
    }
    if (!candidates.size) return [];
    const matches: string[] = [];
    const entries = await opendir(shared);
    let scanned = 0;
    for await (const entry of entries) {
      if (++scanned > 512) return [];
      if (!entry.isDirectory() || !/^plugin-[a-z0-9_-]{1,192}$/i.test(entry.name)) continue;
      for (const [name, data] of candidates) {
        if (!entry.name.endsWith("-" + name) || entry.name.length <= name.length + 8) continue;
        const dir = join(shared, entry.name);
        if ((await body(dir))?.equals(data)) {
          matches.push(join(dir, "SKILL.md"));
          break;
        }
      }
    }
    return matches.sort();
  } catch {
    return [];
  }
}

// An array override replaces existing Codex skill rules. Leave those rules
// untouched if present or if the native client cannot confirm its configuration.
const noRules = z.object({
  config: z.object({ skills: z.object({ config: z.array(z.unknown()).max(0).optional() }).nullish() }),
});

export async function mirrorOverrides(connection: CodexAppServerConnection, cwd: string, paths: string[]) {
  if (!paths.length) return {};
  try {
    const answer = await connection.request({
      method: "config/read", params: { cwd, includeLayers: false }, resultSchema: noRules, timeoutMs: 1500,
    });
    if (noRules.safeParse(answer).success) {
      return { "skills.config": paths.map(path => ({ path, enabled: false })) };
    }
  } catch { /* Optional optimization. Keep the native catalog on an unknown client. */ }
  return {};
}
