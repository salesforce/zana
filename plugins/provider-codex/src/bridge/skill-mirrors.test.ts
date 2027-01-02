import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { realpath } from "node:fs/promises";
import type { CodexAppServerConnection } from "./app-server-connection.js";
import { matchingMirrors, mirrorOverrides } from "./skill-mirrors.js";

let home: string, data: string, root: string, managed: string, mirror: string;
const content = "---\nname: memory\ndescription: Notes\n---\nBody";
const matches = () => matchingMirrors([root, root], home, data);
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "mirror-")));
  data = join(home, ".zcc");
  root = join(data, "runtime-skill-snapshots", "1-" + "f".repeat(36), "a".repeat(64), "2");
  managed = join(root, "memory");
  mirror = join(home, ".agents", "skills", "plugin-demo-memory");
  for (const dir of [managed, mirror]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), content);
  }
});
afterEach(async () => rm(home, { recursive: true, force: true }));

it("keeps the immutable copy and ignores different content and non-plugin copies", async () => {
  const path = join(mirror, "SKILL.md");
  expect(await matches()).toEqual([path]);
  expect(await readFile(path, "utf8")).toBe(content);
  await writeFile(path, content + "!");
  expect(await matches()).toEqual([]);
  await writeFile(path, content);
  await rename(mirror, join(mirror, "..", "memory"));
  expect(await matches()).toEqual([]);
});
it("requires a plain single file in both locations, with no policy or helper siblings", async () => {
  for (const dir of [managed, mirror]) {
    const extra = join(dir, "helper.txt");
    await writeFile(extra, "tool");
    expect(await matches()).toEqual([]);
    await rm(extra);
  }
  await mkdir(join(root, "another"));
  expect(await matches()).toEqual([]);
});
it.each(["", "unstructured", content.replace("name: memory", "name: elsewhere"),
  content.replace("name:", "disable-model-invocation: true\nname:"), content + "x".repeat(131072)])(
  "preserves invalid, manual and oversized skills (%#)", async text => {
    for (const d of [managed, mirror]) await writeFile(join(d, "SKILL.md"), text);
    expect(await matches()).toEqual([]);
  },
);
it("ignores absent inputs and roots outside the trusted snapshot layout", async () => {
  for (const roots of [[], [home], [managed], Array(65).fill(root)]) {
    expect(await matchingMirrors(roots, home, data)).toEqual([]);
  }
  await rm(mirror, { recursive: true });
  expect(await matches()).toEqual([]);
  await rm(root, { recursive: true });
  expect(await matches()).toEqual([]);
});
it.skipIf(process.platform === "win32")("never follows symlinked user copies", async () => {
  await rm(mirror, { recursive: true });
  await symlink(managed, mirror, "dir");
  expect(await matches()).toEqual([]);
});
it("leaves native policy arrays intact even when the client cannot report them", async () => {
  const request = vi.fn();
  const conn = { request } as unknown as CodexAppServerConnection;
  expect(await mirrorOverrides(conn, home, [])).toEqual({});
  expect(request).not.toHaveBeenCalled();
  for (const config of [{ skills: { config: [{ path: "custom", enabled: false }] } }, { skills: "bad" }]) {
    request.mockResolvedValueOnce({ config });
    expect(await mirrorOverrides(conn, home, [mirror])).toEqual({});
  }
  request.mockRejectedValueOnce(Error("unknown method"));
  expect(await mirrorOverrides(conn, home, [mirror])).toEqual({});
  request.mockResolvedValueOnce({ config: {} });
  expect(await mirrorOverrides(conn, home, [mirror])).toEqual({
    "skills.config": [{ path: mirror, enabled: false }],
  });
});
