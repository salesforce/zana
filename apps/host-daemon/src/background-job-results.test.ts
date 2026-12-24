import { mkdtemp, rm, writeFile, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backgroundResults } from "./background-job-results.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "queue-artifacts-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const job = (result: unknown) => ({ id: "test", state: "succeeded" as const, result });
it("passes through inline output and rejects invalid references and oversize data", async () => {
  const store = backgroundResults(dir);
  expect(await store.load(null)).toBeNull();
  expect(await store.load(job(await store.save({ file: "../other" })))).toEqual(job({ file: "../other" }));
  await expect(store.load(job({ file: "../other" }))).rejects.toThrow(/Invalid/);
  await expect(store.save("x".repeat(2 ** 21))).rejects.toThrow(/2 MiB/);
});
it("recovers a large patch from private storage and blocks corrupt or missing evidence", async () => {
  const patch = { diff: "🦉".repeat(60000) };
  const result = await backgroundResults(dir).save(patch);
  const path = join(dir, result.file!);
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await backgroundResults(dir).load(job(result))).toEqual(job(patch));
  await writeFile(path, '{}');
  expect(await backgroundResults(dir).load(job(result))).toMatchObject({ state: "blocked" });
  await rm(path);
  expect(await backgroundResults(dir).load(job(result))).toMatchObject({ state: "blocked" });
});
it("bounds retained patches and sweeps interrupted temporary files", async () => {
  const store = backgroundResults(dir);
  await writeFile(join(dir, "a".repeat(36) + ".tmp"), "");
  for (let i = 0; i < 104; i++) await store.save("x".repeat(17000) + i);
  expect(await readdir(dir)).toHaveLength(101);
});
