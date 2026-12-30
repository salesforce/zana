import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "./fixtures/app.js";
import { installExampleWorker } from "./sdk/task-worker.js";

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: "1" },
  initialConfig: {
    theme: "light",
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

test("an external worker returns results in Tasks without starting a preset", async ({ app, home }, testInfo) => {
  const { win, cli } = await setup(app, home);
  const { task } = await cli([
    "create",
    "--priority",
    "urgent",
    "--title",
    "Check duration rounding",
    "--description",
    "Report rounding boundaries for 0, 29 and 30 seconds.",
  ]);
  await cli([
    "comment",
    task.key,
    "--body",
    "Please include the 30-second boundary in the report.",
    "--author",
    "Sam",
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
  const detail = win.locator(".tasks-detail");
  await expect(
    detail.getByRole("tab", { name: "Description" }),
  ).toHaveAttribute("aria-selected", "true");
  await detail.getByRole("button", { name: "Run task", exact: true }).click();
  await expect(
    detail.getByText("Result only · No GitHub writes"),
  ).toBeVisible();
  await detail.getByRole("button", { name: "Run for result" }).click();
  await expect(
    win.getByText("Checked rounding boundaries", { exact: true }).first(),
  ).toBeVisible({ timeout: 20000 });
  await detail.getByRole("button", { name: "View report" }).click();
  await expect(
    detail.getByRole("tabpanel", { name: "Verification" }),
  ).toContainText("Checked rounding boundaries");
  await expect(detail.getByText(/Worker verification/)).toBeVisible();
  await expect(
    detail.getByText("Report rounding boundaries for 0, 29 and 30 seconds."),
  ).toBeHidden();
  await detail.getByRole("tab", { name: "Activity" }).click();
  await expect(
    detail.getByRole("button", { name: "Filter activity" }),
  ).toBeVisible();
  const active = detail.getByRole("tab", { name: "Activity" });
  const result = detail.locator(".tasks-result");
  // Chromium snaps borders to the device pixel grid at fractional desktop zoom.
  const underline = await active.evaluate((el) => {
    const css = getComputedStyle(el);
    return {
      width: parseFloat(css.borderBottomWidth),
      color: css.borderBottomColor,
    };
  });
  expect(underline.width).toBeGreaterThanOrEqual(1);
  expect(underline.color).not.toBe("rgba(0, 0, 0, 0)");
  await expect(active.locator("svg")).toHaveCSS("width", "15px");
  await expect(result).toHaveCSS("border-radius", "12px");
  await expect(result).toHaveAttribute("data-tone", "success");
  await expect(detail.locator(".tasks-result-proof")).toBeVisible();
  await expect(detail.locator(".tasks-comment-composer")).toBeVisible();
  expect(
    (await detail.locator(".tasks-comment-composer").boundingBox())!.height,
  ).toBeLessThan(125);
  const mode = detail.getByRole("button", { name: "Comment mode" });
  await expect(mode).toHaveText("Add note");
  await mode.click();
  await expect(
    win.getByRole("option", { name: "Message agent" }),
  ).toBeDisabled();
  await win.keyboard.press("Escape");
  const composer = detail.locator(".tasks-comment-composer");
  const file = (name: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("rounding check"),
  });
  await composer
    .locator("[contenteditable=true]")
    .drop({ files: [file("proof.txt"), file("discard.txt")] });
  await expect(composer.getByText("proof.txt")).toHaveCount(1);
  await composer.getByRole("button", { name: "Remove discard.txt" }).click();
  await composer
    .locator(".tasks-comment-tools")
    .drop({ files: file("details.txt") });
  await expect(composer.getByText("details.txt")).toBeVisible();
  await expect(composer.getByText("Drop files to attach")).toHaveCount(0);
  await composer.getByRole("button", { name: "Save note" }).click();
  await expect(detail.getByRole("link", { name: /proof.txt/ })).toBeVisible();
  await expect(detail.getByRole("link", { name: /details.txt/ })).toBeVisible();
  await expect(detail.getByText("discard.txt")).toHaveCount(0);
  await detail.screenshot({
    path: testInfo.outputPath("task-result.png"),
    animations: "disabled",
    scale: "css",
  });
  await detail.getByRole("tab", { name: "Description" }).click();
  await expect(
    detail.getByText("Report rounding boundaries for 0, 29 and 30 seconds."),
  ).toBeVisible();
  expect(await cli(["result", task.key])).toMatchObject({
    state: "succeeded",
    result: { kind: "report" },
  });
  expect(await cli(["show", task.key])).toMatchObject({
    task: { status: "in_review" },
    taskThreads: [],
  });
  await detail.getByRole("button", { name: "Status", exact: true }).click();
  await win.getByRole("option", { name: "Done", exact: true }).click();
  await expect(result.getByText("Completed", { exact: true })).toBeVisible();
  await detail.getByRole("tab", { name: "Activity" }).click();
  await expect(
    detail.getByText("Please include the 30-second boundary in the report."),
  ).toBeVisible();
  await detail.screenshot({
    path: testInfo.outputPath("task-completed.png"),
    animations: "disabled",
    scale: "css",
  });
});
