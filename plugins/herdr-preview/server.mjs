import { readFile } from 'node:fs/promises';
import { createAgentWorkbenches } from './agent-workbench.mjs';
import { createFleetWorkbenches } from './fleet-workbench.mjs';
import { createWorkbench } from './workbench.mjs';
import { subscribeHerdr } from './herdr-socket.mjs';
import { createAttention } from './attention.mjs';

async function loadTrial() {
  try { return JSON.parse(await readFile(new URL('./trial.json', import.meta.url), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

export default async function plugin(zcc) {
  const trial = await loadTrial();
  const workbench = createWorkbench({ zcc, trial });
  const agents = createAgentWorkbenches({ zcc, trial });
  const fleet = createFleetWorkbenches({ zcc, trial, workbench });
  const attention = createAttention({ zcc, subscribe: subscribeHerdr, resolveProject: workbench.resolveProject, snapshot: workbench.snapshot, defaultProjectId: workbench.defaultProjectId });
  workbench.setAttention(attention);
  zcc.rpc.method('terminalTarget', workbench.target);
  zcc.rpc.method('overview', workbench.overview);
  zcc.rpc.method('pane', workbench.pane);
  zcc.rpc.method('nativeAgents', workbench.nativeAgents);
  zcc.rpc.method('desktop.focusNativeAgent', workbench.focusNativeAgent);
  zcc.rpc.method('desktop.paneAction', workbench.action);
  zcc.rpc.method('desktop.startWorkbench', workbench.start);
  zcc.rpc.method('desktop.finishWorkbench', workbench.finish);
  for (const name of ['start', 'read', 'send', 'action', 'close']) zcc.rpc.method('desktop.agent.' + name, agents[name]);
  for (const name of ['start', 'sync', 'read', 'send', 'output', 'action', 'close']) zcc.rpc.method('desktop.fleet.' + name, fleet[name]);
  zcc.background.service('herdr-attention', () => { attention.start(); return () => Promise.all([attention.stop(), agents.stop(), fleet.stop()]); });
}
