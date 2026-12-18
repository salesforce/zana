import { parseArgs } from 'node:util';
import { errResult, type CliResult } from '../cli-result.js';
import type { ProductHttpDeps } from '../product-http.js';
import { runRemoteWork } from './remote-work.js';

export const remoteMachineUsage = `Remote machines (requires a paired Project and the installed remote-work command):
  zcc machine providers|targets
  zcc machine preflight [--target ID]
  zcc machine create|reserve --request-id UUID --revision SHA256 [--target ID]
  zcc machine list --remote [--target ID]
  zcc machine show RUN_ID --remote [--target ID]
  zcc machine suspend|resume|reconcile RUN_ID [--target ID]
Use --target when more than one destination is paired. Use --json for structured output.
Creation and resume can incur charges. Save the request ID and reuse it on retry.`;

function pluginArgs(command: string, args: string[]): string[] | undefined {
  const reserve = command === 'create' || command === 'reserve';
  const discover = command === 'providers' || command === 'targets';
  const value = { type: 'string' } as const;
  const { values, positionals, tokens } = parseArgs({
    args, allowPositionals: true, tokens: true,
    options: { remote: { type: 'boolean' }, target: value, 'request-id': value, revision: value }
  });
  const flags = tokens.filter(token => token.kind === 'option');
  if (flags.length !== Object.keys(values).length || args.includes('--') || flags.some(flag => flag.value === '')) return;
  if (!reserve && (values['request-id'] || values.revision)) return;
  if (discover && values.target) return;
  const target = values.target ? ['--target', values.target] : [];
  if (command === 'list') {
    if (positionals.length === 1 && positionals[0] === 'remote') return ['machines', ...target];
    if (!positionals.length && (values.remote || values.target)) return ['machines', ...target];
    return;
  }
  if (command === 'show' && !values.remote && !values.target) return;
  if (['show', 'suspend', 'resume', 'reconcile'].includes(command)) {
    if (positionals.length !== 1 || !positionals[0]) return;
    return [...(command === 'show' ? [] : ['machine']), command, positionals[0], ...target];
  }
  if (positionals.length) return;
  if (reserve) {
    if (!values['request-id'] || !values.revision) return;
    return ['reserve', '--request-id', values['request-id'], '--revision', values.revision, ...target];
  }
  if (discover) return ['targets'];
  if (command === 'preflight') return ['preflight', ...target];
}

export async function runRemoteMachine(command: string, args: string[], json: boolean, deps?: ProductHttpDeps): Promise<CliResult> {
  let argv;
  try {
    argv = pluginArgs(command, args);
  } catch {
    return errResult(remoteMachineUsage, 2);
  }
  return argv ? runRemoteWork(argv, json, deps) : errResult(remoteMachineUsage, 2);
}
