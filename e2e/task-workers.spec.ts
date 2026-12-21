import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/app.js";
import { installExampleWorker } from "./sdk/task-worker.js";

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: "1" },
  initialConfig: {
    sponsorPromptDismissed: true,
    pluginFolderInstallEnabled: true,
  },
});
test("an external worker returns results in Tasks without starting a preset", async ({
  app,
  home,
}) => {
  test.setTimeout(100000);
  const win = app.window;
  await win.setViewportSize({ width: 1440, height: 960 });
  expect(
    await win.evaluate(() =>
      window.cc.extensions.install({ kind: "bundled", id: "tasks" }),
    ),
  ).toMatchObject({ ok: true });
  await installExampleWorker(app, home);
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
