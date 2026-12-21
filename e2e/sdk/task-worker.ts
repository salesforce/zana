import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AppHandle, expect } from "../fixtures/app.js";
import { stubNativeDialogs, stubOpenDialog } from "./native-dialog.js";

export async function installExampleWorker(app: AppHandle, home: string) {
  const win = app.window;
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
}
