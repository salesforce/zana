import { parseArgs } from 'node:util';
import { CommandIdSchema } from '@zana-ai/zcc-domain';
import { errResult, textResult, type CliResult } from '../cli-result.js';
import { automationUsage, remoteThreadUsage } from '../guide-chapters.js';
import type { ProductHttpDeps } from '../product-http.js';
import { runRemoteWork } from './remote-work.js';

interface RemoteVerb {
  action: string;
  id?: 'required' | 'optional';
  required?: string[];
  optional?: string[];
}

const receipt = ['request-id', 'revision'];
const timing = ['at', 'cron', 'timezone'];
const spawnSources = ['machine', 'continue-from', 'fork-from'];
const automations = new Map<string, RemoteVerb>([
  ['create', { action: 'submit', required: [...receipt, 'prompt'], optional: timing }],
  ['list', { action: 'schedules' }],
  ['show', { action: 'show', id: 'required' }],
  ['update', { action: 'update', id: 'required', required: receipt, optional: ['prompt', ...timing] }],
  ['pause', { action: 'pause', id: 'required' }],
  ['resume', { action: 'resume', id: 'required' }],
  ['run', { action: 'run-now', id: 'required', required: receipt }],
  ['runs', { action: 'history', id: 'optional' }],
  ['delete', { action: 'delete', id: 'required', required: ['request-id'] }],
  ['wait', { action: 'wait', id: 'required', optional: ['timeout'] }]
]);

function pluginArgs(verb: RemoteVerb, args: string[], spawn: boolean): string[] | undefined {
  const { required = [], optional = [], id, action } = verb;
  const target = spawn ? 'remote-target' : 'target';
  const keys = [...required, ...optional, target];
  const options = Object.fromEntries(keys.map(key => [key, { type: 'string' as const }]));
  const { positionals, values, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true });
  const flags = tokens.filter(token => token.kind === 'option');
  if (args.includes('--') || flags.length !== Object.keys(values).length
    || flags.some(flag => !flag.value?.trim() || flag.value.startsWith('--'))) return;
  if (positionals.length > (id ? 1 : 0) || (id === 'required' && !positionals[0])) return;
  if (required.some(key => !values[key]) || (spawn && !values[target])) return;
  if (spawn) {
    const sources = spawnSources.map(key => values[key]).filter(Boolean);
    if (sources.length > 1 || sources.some(source => !CommandIdSchema.safeParse(source).success)) return;
  }
  if ((values.at && values.cron) || Boolean(values.cron) !== Boolean(values.timezone)) return;
  const scheduled = values.at || values.cron;
  if (action === 'submit' && !spawn && !scheduled) return;
  if (action === 'update' && !values.prompt && !scheduled) return;

  const argv = [action === 'history' && !positionals.length ? 'runs' : action, ...positionals];
  for (const key of keys) {
    const value = values[key];
    if (value) argv.push(key === target ? '--target' : `--${key}`, value);
  }
  return argv;
}

export async function runAutomationCommand(command: string | undefined, args: string[], json: boolean, deps: ProductHttpDeps): Promise<CliResult> {
  if (!command || command === 'help') return textResult(automationUsage);
  const verb = automations.get(command);
  if (!verb) return errResult(automationUsage, 2);
  return dispatch(verb, args, json, deps, false);
}

export async function runRemoteThread(args: string[], json: boolean, deps: ProductHttpDeps): Promise<CliResult> {
  return dispatch({ action: 'submit', required: [...receipt, 'prompt'], optional: spawnSources }, args, json, deps, true);
}

function dispatch(verb: RemoteVerb, args: string[], json: boolean, deps: ProductHttpDeps, spawn: boolean) {
  const usage = spawn ? remoteThreadUsage : automationUsage;
  try {
    const argv = pluginArgs(verb, args, spawn);
    return argv ? runRemoteWork(argv, json, deps, spawn ? undefined : 'automation') : errResult(usage, 2);
  } catch {
    return errResult(usage, 2);
  }
}
