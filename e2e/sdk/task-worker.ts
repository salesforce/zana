import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AppHandle, expect } from "../fixtures/app.js";
import { stubNativeDialogs, stubOpenDialog } from "./native-dialog.js";

export async function installExampleWorker(app: AppHandle, home: string, background = false) {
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
        ...(background && { host: "./host.ts" }),
      },
    }),
  );
  if (background) writeFileSync(join(source, "host.ts"), `
    const schema = { "~standard": { validate(value) { return { value }; } } };
    export default {
      experimental_apiVersion: 1,
      experimental_backgroundJob: {
        version: 'fixture-1',
        async execute(job) {
          await new Promise(resolve => setTimeout(resolve, 350));
          return {state:'succeeded',kind:'report',summary:'Completed ' + job.input.title};
        },
      },
      contract: { job: { input: schema, output: schema } },
      handlers: { job(input, context) {
        const q = context.experimental_backgroundJobs;
        return input.op === 'submit' ? q.enqueue(input.id, {title:input.title}) : q.status(input.id);
      }},
    };
  `);
  writeFileSync(
    join(source, "server.mjs"),
    `export default function(api){
    const jobs=new Map();
    const background=${background};
    const call=async (projectId,input)=>(await api.host.projectCall({projectId,method:'job',input})).result;
    api.services.provide({
      taskExecutors(){return [{id:'test',name:'Example worker',enabled:true,version:'1',github:'none',paths:['duration.js'],scope:'Utilities',...(background && {background:{destination:'Fixture machine'}})}]},
      async startTask(input){
        if(background) {
          const ack=await call(input.projectId,{op:'submit',id:input.runId,title:input.title});
          return {accepted:ack.id===input.runId};
        }
        jobs.set(input.runId,input);return {accepted:true}},
      async taskResult(projectId,runId){
        if(background) {
          const job=await call(projectId,{op:'status',id:runId});
          return {jobId:runId,runId,state:job.state,...job.result};
        }
        return jobs.get(runId)?.projectId===projectId?{jobId:'test',runId,state:'succeeded',kind:'report',summary:'Checked rounding boundaries'}:null}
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
