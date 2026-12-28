import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "./fixtures/app.js";
import { installExampleWorker } from "./sdk/task-worker.js";

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: "1" },
  initialConfig: {
    sponsorPromptDismissed: true,
    pluginFolderInstallEnabled: true,
  },
});
async function setup(app: import("./fixtures/app.js").AppHandle, home: string, background = false) {
  test.setTimeout(100000);
  const win = app.window;
  await win.setViewportSize({ width: 1440, height: 960 });
  expect(
    await win.evaluate(() =>
      window.cc.extensions.install({ kind: "bundled", id: "tasks" }),
    ),
  ).toMatchObject({ ok: true });
  await installExampleWorker(app, home, background);
  const project = join(home, "utilities");
  mkdirSync(project);
  const projectId = await win.evaluate(async (path) => {
    const p = await window.cc.projects.add(path);
    if (!p.ok) throw Error(p.message);
    return p.value.id;
  }, project);
  const cli = async (argv: string[]) =>
    win.evaluate(
      async ({ argv, projectId }) => {
        const res = await fetch("/api/v1/plugins/tasks/cli", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ argv: [...argv, "--json"], projectId }),
        });
        const value = await res.json();
        if (value.exitCode !== 0) throw Error(value.stderr);
        return JSON.parse(value.stdout);
      },
      { argv, projectId },
    );
  await cli([
    "project",
    "create",
    "--name",
    "Utilities",
    "--prefix",
    "UT",
    "--link-project",
    projectId,
  ]);
  return { win, cli, projectId };
}

test("the packaged jobs CLI discovers the worker and retrieves its daemon receipt", async ({ app, home }) => {
  const { win, cli, projectId } = await setup(app, home, true);
  const { task } = await cli(["create", "--title", "CLI rounding", "--description", "Check seconds."]);
  const bin = resolve(process.env.ZCC_E2E_APP_ROOT ?? ".", "packages/cli/dist/bin/zcc");
  const env = {
    ...process.env, HOME: home, ZCC_DATA_DIR: join(home, ".zcc"), ZCC_SERVER_URL: new URL(win.url()).origin,
    ZCC_SESSION_ID: undefined, ZCC_THREAD_ID: undefined, BB_THREAD_ID: undefined,
    ZCC_SESSION_TOKEN: undefined, ZCC_PROJECT_ID: projectId,
  };
  async function zcc(...args: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [bin, ...args, "--json"], { env, timeout: 15000 });
    return JSON.parse(stdout);
  }
  // Check what a fresh agent will discover from this installation.
  const data = join(home, ".zcc");
  await expect.poll(() => {
    const manifest = JSON.parse(readFileSync(join(data, "injected-skill-roots.json"), "utf8"));
    const root = manifest.directoryRoots.find((path: string) => manifest.rootOwners[path] === "tasks");
    return root && readFileSync(join(root, "background-jobs", "SKILL.md"), "utf8");
  }).toContain("zcc jobs workers");
  expect(readFileSync(join(data, "skills-generated", "plugin-commands", "SKILL.md"), "utf8")).toContain("zcc jobs submit");
  expect(await zcc("jobs", "workers", "--task", task.key)).toMatchObject([{ executor: "example-worker/test" }]);
  const run = await zcc("jobs", "submit", "--task", task.key, "--worker", "test");
  expect(run).toMatchObject({ destination: "Fixture machine", confirmed: true });
  expect(await zcc("tasks", "jobs", "list")).toMatchObject([{ runId: run.runId }]);
  await expect.poll(() => zcc("jobs", "status", run.runId), { timeout: 20000 }).toMatchObject({ state: "succeeded" });
  expect(await zcc("jobs", "results", run.runId)).toMatchObject({
    key: task.key, result: { kind: "report", summary: "Completed CLI rounding" },
  });
});

test("a Project worker saves a batch and returns both results through the daemon", async ({ app, home }) => {
  const { win, cli } = await setup(app, home, true);
  for (const title of ["Check minutes", "Check seconds"]) {
    await cli(["create", "--title", title, "--description", "Verify rounding."]);
  }
  await win.locator(".nav-item", { hasText: "Tasks" }).first().click();
  await win.getByText("Utilities", { exact: true }).first().click();
  await win.getByRole("button", { name: "Queue tasks", exact: true }).click();
  for (const title of ["Check minutes", "Check seconds"])
    await win.getByRole("checkbox", { name: new RegExp(title) }).check();
  await win.getByRole("button", { name: "Queue selected (2)" }).click();
  await expect(win.getByText(/2 of 2 saved on Fixture machine/)).toBeVisible();
  for (const key of ["UT-1", "UT-2"])
    await expect.poll(() => cli(["result", key]), { timeout: 20_000 }).toMatchObject({
      state: "succeeded", result: { kind: "report", summary: expect.stringContaining("Completed Check") },
    });
});

test("an external worker returns results in Tasks without starting a preset", async ({ app, home }) => {
  const { win, cli } = await setup(app, home);
  const { task } = await cli([
    "create",
    "--title",
    "Check duration rounding",
    "--description",
    "Report rounding boundaries for 0, 29 and 30 seconds.",
  ]);
  await expect
    .poll(() => cli(["workers", task.key]))
    .toMatchObject([{ executor: "example-worker/test" }]);
  await win.locator(".nav-item", { hasText: "Tasks" }).first().click();
  await win
    .getByRole("button", {
      name: "Open " + task.key + ": " + task.title,
      exact: true,
    })
    .click();
  await win.getByRole("button", { name: "Run for result" }).click();
  await expect(
    win.getByText("Checked rounding boundaries", { exact: true }).first(),
  ).toBeVisible({ timeout: 20000 });
  expect(await cli(["result", task.key])).toMatchObject({
    state: "succeeded",
    result: { kind: "report" },
  });
  expect(await cli(["show", task.key])).toMatchObject({
    task: { status: "in_review" },
    taskThreads: [],
  });
});
