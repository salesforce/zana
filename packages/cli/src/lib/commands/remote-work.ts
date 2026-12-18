import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { CommandIdSchema, isPluginId } from '@zana-ai/zcc-domain';
import { errResult, type CliResult } from '../cli-result.js';
import type { PluginCliContributionEntry } from '../plugin-cli-proxy.js';
import { productRequest, resolveServerUrl, type ProductHttpDeps } from '../product-http.js';
import type { CliDeps } from '../run-cli.js';
import { resolveCallerIdentity, type CallerIdentity } from '../session-identity.js';

interface RemotePlugin {
  local: Required<Pick<ProductHttpDeps, 'serverUrl' | 'fetchImpl'>>;
  path: string;
  identity: CallerIdentity;
}

async function resolveRemotePlugin(deps?: ProductHttpDeps, alias?: string, signal?: AbortSignal): Promise<RemotePlugin | CliResult> {
  const server = URL.parse(resolveServerUrl(deps));
  if (!server || !['http:', 'https:'].includes(server.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(server.hostname)
    || server.username || server.password || server.pathname !== '/' || server.search || server.hash) {
    return errResult('Remote work requires a local Zana product server.');
  }
  const local: RemotePlugin['local'] = {
    serverUrl: server.origin,
    fetchImpl: (url, init) => {
      const deadline = init?.signal ?? AbortSignal.timeout(15_000);
      return (deps?.fetchImpl ?? fetch)(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    }
  };
  const identity = await resolveCallerIdentity(local);
  signal?.throwIfAborted();
  if (!identity.projectId) return errResult('Run this command from a paired Zana Project.');
  const listed = await productRequest<{ cliCommands: PluginCliContributionEntry[] }>('GET', '/api/v1/plugins/contributions', { deps: local });
  if (!listed.ok) return listed.result;
  const commands = Array.isArray(listed.data?.cliCommands) ? listed.data.cliCommands : [];
  if (alias && commands.some(row => row?.name === alias)) {
    return errResult(`An installed command conflicts with the ${alias} alias. Use zcc remote-work directly.`);
  }
  const matches = commands.filter(row => row?.name === 'remote-work');
  if (matches.length !== 1 || typeof matches[0].pluginId !== 'string' || !isPluginId(matches[0].pluginId)) {
    return errResult('Expected one installed remote-work CLI command. Check Plugins.');
  }
  const path = `/api/v1/plugins/${encodeURIComponent(matches[0].pluginId)}/cli`;
  return { local, path, identity };
}

export async function runRemoteWork(argv: string[], json: boolean, deps?: ProductHttpDeps, alias?: string): Promise<CliResult> {
  const plugin = await resolveRemotePlugin(deps, alias);
  if ('exitCode' in plugin) return plugin;
  const { local, path, identity } = plugin;
  const mutating = !['targets', 'preflight', 'machines', 'show', 'schedules', 'runs', 'history', 'wait'].includes(argv[0]);
  const interrupted = () => errResult(mutating
    ? 'Remote operation unconfirmed. Check the original schedule or run with zcc remote-work show on the same target before retrying. Never replace a request ID.'
    : 'Invalid remote-work response. Check the plugin and local Zana server.');
  const ran = await productRequest<CliResult & { error?: { message: string } }>('POST', path, {
    deps: local, signal: AbortSignal.timeout(305_000), body: { argv: json ? [...argv, '--json'] : argv, cwd: process.cwd(), ...identity }
  }).catch(() => undefined);
  if (!ran) return interrupted();
  if (!ran.ok) return mutating && ran.result.exitCode === 1 ? interrupted() : ran.result;
  const result = ran.data;
  if (result?.error) return errResult(result.error.message);
  if (!Number.isInteger(result?.exitCode) || typeof result.stdout !== 'string' || (result.exitCode === 0 && !result.stdout.trim())
    || (result.stderr != null && typeof result.stderr !== 'string')) {
    return interrupted();
  }
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr || undefined };
}

const watchUsage = 'Usage: zcc remote-work team watch ROOM [CURSOR] [--target ID] [--once] [--json]\n'
  + 'Streams one JSON batch per line. Resume with the last team.cursor (default 0). Use --once for one poll.';

function watchOptions(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args, allowPositionals: true, tokens: true, options: { target: { type: 'string' }, once: { type: 'boolean' } }
  });
  const [room, raw = '0'] = positionals;
  if (args.includes('--') || tokens.filter(token => token.kind === 'option').length !== Object.keys(values).length
    || positionals.length > 2 || !CommandIdSchema.safeParse(room).success || !/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw))
    || (values.target !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(values.target))) return;
  return { room, cursor: Number(raw), target: values.target ? ['--target', values.target] : [], once: values.once };
}

async function pollTeam({ local, path, identity }: RemotePlugin, room: string, cursor: number, target: string[]) {
  const argv = ['team', 'watch', room, String(cursor), ...target, '--json'];
  let retryable = true;
  const ran = await productRequest<CliResult>('POST', path, {
    body: { argv, cwd: process.cwd(), ...identity },
    deps: { ...local, fetchImpl: async (url, init) => {
      const response = await local.fetchImpl(url, init);
      retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      return response;
    } }
  }).catch(() => undefined);
  if (!ran || (!ran.ok && retryable)) return;
  if (!ran.ok) return ran.result;
  const result = ran.data;
  const invalid = errResult('Invalid remote-work team watch response.');
  if (!Number.isInteger(result?.exitCode) || result.exitCode < 0 || result.exitCode > 255 || typeof result.stdout !== 'string' || 'error' in result
    || (result.stderr != null && typeof result.stderr !== 'string')) return invalid;
  let batch;
  try {
    batch = JSON.parse(result.stdout);
  } catch {
    return invalid;
  }
  if (result.exitCode !== 0) {
    const code = batch?.error?.code;
    if (code === 'UNAVAILABLE' || code === 'TIMEOUT') return;
    return typeof code === 'string' && /^[A-Z_]{1,64}$/.test(code) ? errResult(`Team watch failed: ${code}.`, result.exitCode) : invalid;
  }
  const team = batch?.team;
  if ((batch?.ok !== undefined && batch.ok !== true) || batch?.error || !Array.isArray(team?.events)) return invalid;
  if (team.id !== undefined && team.id !== room) return invalid;
  let next = cursor;
  for (const event of team.events) {
    if (!Number.isSafeInteger(event?.seq) || event.seq <= next) return invalid;
    next = event.seq;
  }
  if (team.cursor !== next) return invalid;
  return { line: `${JSON.stringify(batch)}\n`, cursor: next };
}

function writeLine(line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(line, error => error ? reject(error) : resolve());
  });
}

export async function runRemoteTeamWatch(args: string[], deps?: Partial<CliDeps>): Promise<CliResult> {
  if (args.includes('--help') || args.includes('-h')) return { exitCode: 0, stdout: `${watchUsage}\n` };
  let options;
  try {
    options = watchOptions(args);
  } catch {
    return errResult(watchUsage, 2);
  }
  if (!options) return errResult(watchUsage, 2);
  const { room, target, once } = options;
  let cursor = options.cursor;
  const stop = new AbortController();
  const signal = deps?.signal ? AbortSignal.any([stop.signal, deps.signal]) : stop.signal;
  const interrupt = () => stop.abort();
  const disconnected = () => stop.abort('disconnected');
  const resume = (result: CliResult) => ({ ...result, stderr: `${result.stderr ?? ''}Resume with cursor ${cursor}.\n` });
  const pause = (ms: number) => deps?.sleep ? deps.sleep(ms) : delay(ms, undefined, { signal });
  const emit = deps?.onStdout ?? writeLine;
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  if (!deps?.onStdout) process.stdout.on('error', disconnected).on('close', disconnected);
  try {
    signal.throwIfAborted();
    const plugin = await resolveRemotePlugin(deps, undefined, signal);
    signal.throwIfAborted();
    if ('exitCode' in plugin) return resume(plugin);
    let failures = 0;
    while (true) {
      signal.throwIfAborted();
      const batch = await pollTeam(plugin, room, cursor, target);
      signal.throwIfAborted();
      if (!batch) {
        if (once || failures >= 3) return resume(errResult('Team watch disconnected.'));
        await pause(250 * 2 ** failures++);
        continue;
      }
      if ('exitCode' in batch) return resume(batch);
      if (once) return { exitCode: 0, stdout: batch.line };
      failures = 0;
      await emit(batch.line);
      const heartbeat = cursor === batch.cursor;
      cursor = batch.cursor;
      if (heartbeat) await pause(250);
    }
  } catch {
    return resume(signal.aborted && signal.reason !== 'disconnected'
      ? errResult('Team watch interrupted.', 130) : errResult('Team watch disconnected.'));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    process.stdout.off('error', disconnected).off('close', disconnected);
  }
}
