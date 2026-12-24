import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, opendir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BackgroundJobSnapshot } from "@zana-ai/zcc-plugin-sdk/host";

const maxBytes = 2 * 1024 * 1024;
const fileName = /^[0-9a-f]{64}\.json$/;
function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The serial executor is the only writer. Keep the queue journal small even
// for full patches. Write and sync content before the queue records its key.
export function backgroundResults(directory: string) {
  async function save(value: unknown) {
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > maxBytes) throw new Error("Job result exceeds 2 MiB.");
    if (bytes.length < 15 * 1024) return { inline: value };
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const name = digest(bytes) + ".json";
    const temp = join(directory, randomUUID() + ".tmp");
    try {
      const handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally { await handle.close(); }
      await rename(temp, join(directory, name));
    } finally { await rm(temp, { force: true }); }
    // Keep more files than the 100 terminal records, including an in-flight
    // write. Refreshing identical content above refreshes its retention too.
    const files: { path: string; time: number }[] = [];
    for await (const file of await opendir(directory)) {
      if (!file.isFile()) continue;
      const path = join(directory, file.name);
      if (/^[0-9a-f-]{36}\.tmp$/.test(file.name)) {
        await rm(path, { force: true });
      } else if (fileName.test(file.name) && file.name !== name) {
        files.push({ path, time: (await stat(path)).mtimeMs });
        if (files.length > 256) throw new Error("Inspect background job storage before continuing.");
      }
    }
    files.sort((a, b) => b.time - a.time);
    for (const old of files.slice(100)) await rm(old.path, { force: true });
    return { file: name };
  }

  async function load<T extends BackgroundJobSnapshot | null>(job: T): Promise<T> {
    if (job?.state !== "succeeded") return job;
    const reference = job.result as { inline?: unknown; file?: string };
    if (reference && Object.hasOwn(reference, "inline")) return { ...job, result: reference.inline };
    const name = reference?.file;
    if (!name || !fileName.test(name)) throw new Error("Invalid background result reference.");
    try {
      const handle = await open(join(directory, name), "r");
      try {
        const info = await handle.stat();
        if (info.size > maxBytes || !info.isFile()) throw new Error();
        const bytes = Buffer.alloc(info.size);
        const { bytesRead } = await handle.read(bytes);
        if (bytesRead !== bytes.length || digest(bytes) + ".json" !== name) throw new Error();
        return { ...job, result: JSON.parse(bytes.toString("utf8")) };
      } finally { await handle.close(); }
    } catch {
      return { ...job, state: "blocked", result: undefined, summary: "Saved result missing or damaged. Inspect the original job." };
    }
  }
  return { save, load };
}
