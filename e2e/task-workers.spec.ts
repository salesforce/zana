import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/app.js";
import { stubNativeDialogs, stubOpenDialog } from "./sdk/native-dialog.js";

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
  const source = join(home, "zcc-plugin-example-worker");
  mkdirSync(source);
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      name: "zcc-plugin-example-worker",
      version: "1.0.0",
      type: "module",
      engines: { zcc: ">=1.0.0", zccPluginSdk: ">=0.1.0" },
      zcc: {
        name: "Example worker",
        description: "Unattended task fixture",
        branding: { icon: "Puzzle" },
        server: "./server.mjs",
      },
    }),
  );
  writeFileSync(
    join(source, "server.mjs"),
    `export default function(api){
    const jobs=new Map();
    api.services.provide({
      taskExecutors(){return [{id:'test',name:'Example worker',enabled:true,version:'1',github:'none',paths:['duration.js'],scope:'Utilities'}]},
      startTask(input){jobs.set(input.runId,input);return {accepted:true}},
      taskResult(projectId,runId){return jobs.get(runId)?.projectId===projectId?{jobId:'test',runId,state:'succeeded',kind:'report',summary:'Checked rounding boundaries'}:null}
    });
    api.rpc.method('announce',async()=>{await api.services.use('tasks').registerTaskWorker(api.pluginId);return api.pluginId;});
  }`,
  );
  expect(
    await win.evaluate(() =>
      window.cc.extensions.install({ kind: "bundled", id: "tasks" }),
    ),
  ).toMatchObject({ ok: true });
  await stubOpenDialog(app.electron, [[source]]);
  await stubNativeDialogs(app.electron, [0, 0, 0]);
  const installed = await win.evaluate(() =>
    window.cc.extensions.install({ kind: "localDir" }),
  );
  if (!installed.ok) throw new Error(installed.message);
  await expect
    .poll(() =>
      win.evaluate(
        async () =>
          (await window.cc.pluginApps.list()).find(
            (p) => p.id === "example-worker",
          )?.status,
      ),
    )
    .toBe("running");
  expect(
    await win.evaluate(() =>
      window.cc.pluginApps.callRpc("example-worker", "announce", {}),
    ),
  ).toBe("example-worker");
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
