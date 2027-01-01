import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

const maxBytes = 8192;
// Codex -c uses dotted keys. No subkeys, quoting, assignments or arbitrary flags.
const pluginId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,95}@[A-Za-z0-9_][A-Za-z0-9_-]{0,95}$/);
const exclusions = z.array(pluginId).max(64);

/** Host-local preference for Zana Codex threads. Never consult the Project or the turn environment. */
export function excludedPluginArgs(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string[] {
  const root = env.ZCC_DATA_DIR?.trim() || env.ZCC_CENTER_DIR?.trim() || join(home, ".zcc");
  if (!isAbsolute(root)) return [];
  let fd: number | undefined;
  try {
    fd = openSync(join(root, "codex-plugin-exclusions.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Invalid exclusions file");
    const data = Buffer.alloc(stat.size + 1);
    if (readSync(fd, data, 0, data.length, 0) !== stat.size) throw new Error("Exclusions file changed");
    const ids = exclusions.parse(JSON.parse(data.toString("utf8", 0, stat.size)));
    return [...new Set(ids)].flatMap(id => ["-c", `plugins.${id}.enabled=false`]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("Codex plugin exclusions were unreadable or invalid. Using the native plugin list.");
    }
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
