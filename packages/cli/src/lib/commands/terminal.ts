import { deprecation, errResult, type CliResult } from '../cli-result.js';
import { flagValue, hasFlag, splitSentinel, stripFlags } from '../flag-parse.js';
import { validateTargetFlags } from './environment-target.js';
import { runPreviewCommand } from './preview.js';
import { terminalScope, terminalScopeFlags, terminalTarget } from './terminal-target.js';
import {
  nowMs,
  productRequest,
  renderOrJson,
  sleepMs,
  type ProductHttpDeps
} from '../product-http.js';

interface TerminalRow {
  id?: string;
  projectId?: string;
  hostId?: string;
  workspaceEnvironmentId?: string;
  title?: string;
  status?: string;
  cwd?: string;
  pid?: number;
  launchCommand?: string;
  exitCode?: number;
}

function sessionsFrom(data: unknown): TerminalRow[] | undefined {
  if (Array.isArray(data)) return data as TerminalRow[];
  if (data && typeof data === 'object' && Array.isArray((data as { sessions?: unknown }).sessions)) {
    return (data as { sessions: TerminalRow[] }).sessions;
  }
}

function formatSession(row: TerminalRow): string {
  const target = row.hostId ? `\t${row.hostId}\t${row.workspaceEnvironmentId ?? '-'}` : '';
  return `${row.id ?? '?'}\t${row.status ?? '?'}\t${row.projectId ?? '-'}\t${row.title ?? ''}${target}`;
}

function parseDuration(raw: string): number | undefined {
  const match = /^(\d+)(ms|s|m|h)?$/.exec(raw.trim());
  if (!match) return undefined;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = match[2] ?? 's';
  if (unit === 'ms') return n;
  if (unit === 's') return n * 1000;
  if (unit === 'm') return n * 60_000;
  return n * 3_600_000;
}

type SessionFilter = (row: TerminalRow) => boolean;

async function readSession(id: string, matches: SessionFilter, deps?: ProductHttpDeps) {
  const result = await productRequest<{ session?: TerminalRow }>('GET', `/api/v1/terminals/${encodeURIComponent(id)}`, { deps });
  if (!result.ok) return result;
  const row = result.data?.session ?? result.data as TerminalRow;
  if (row?.id !== id || !matches(row)) {
    return { ok: false as const, result: errResult(`Terminal ${id} does not match the requested target`, 3) };
  }
  return { ok: true as const, row };
}

async function waitForTerminal(
  id: string, matches: SessionFilter, timeoutMs: number, json: boolean, deps: ProductHttpDeps | undefined,
  options: { run?: boolean; contains?: string; waitExit: boolean }
): Promise<CliResult> {
  const deadline = nowMs(deps) + timeoutMs;
  let matched = !options.contains;
  while (nowMs(deps) < deadline) {
    const shown = await readSession(id, matches, deps);
    if (!shown.ok) return shown.result;
    const { row } = shown;
    const exited = row.status === 'exited';
    if (!matched || (exited && options.run)) {
      const output = await productRequest<{ text: string; truncated?: boolean }>(
        'GET', `/api/v1/terminals/${encodeURIComponent(id)}/output`, { deps }
      );
      if (!output.ok) return output.result;
      if (typeof output.data?.text !== 'string') return errResult(`Invalid output for terminal ${id}`);
      if (options.run) {
        const code = row.exitCode;
        const known = typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 255;
        const result = json ? renderOrJson(true, { ...output.data, session: row }, '') : { stdout: output.data.text };
        const warning = !known ? `Terminal ${id} exited without a valid command status\n`
          : output.data.truncated && !json ? `Terminal ${id} output was truncated\n` : undefined;
        return { ...result, exitCode: known ? code : 1, stderr: warning };
      }
      matched = output.data.text.includes(options.contains!);
    }
    if (matched && (!options.waitExit || exited)) return renderOrJson(json, row, `${id} ${row.status ?? ''}\n`);
    if (exited) return errResult(`terminal ${id} exited without matching output`);
    await sleepMs(500, deps);
  }
  return errResult(`timed out waiting for terminal ${id}; it may still be running`, 124);
}

async function launchTerminal(run: boolean, args: string[], json: boolean, deps?: ProductHttpDeps): Promise<CliResult> {
  const { head, tail } = splitSentinel(args);
  const flags = [...terminalScopeFlags, '--title', '--command', '--thread', ...(run ? ['--timeout'] : [])];
  const invalid = validateTargetFlags(head, flags);
  if (invalid) return invalid;
  const extra = stripFlags(head, flags, ['--remote']);
  if (extra.length) return errResult(`Unexpected terminal option ${extra[0]}; use --command or -- before argv`, 2);
  const scope = terminalScope(head);
  const legacy = flagValue(head, '--thread');
  if (legacy && (scope.projectId || scope.environmentId || scope.hostId || scope.remote)) {
    return errResult('Do not combine --thread with a terminal target', 2);
  }
  scope.projectId ??= legacy;
  const raw = flagValue(head, '--command');
  if (args.includes('--') && (raw || !tail[0])) return errResult('Use either --command <shell text> or -- <program> [args...]', 2);
  const command = tail.length ? tail.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ') : raw?.trim();
  if (run && !command) return errResult('terminal run requires --command <shell text> or -- <program> [args...]', 2);
  if (command && (command.length > 10_000 || command.includes('\0'))) return errResult('Invalid terminal command (maximum 10000 characters)', 2);
  const timeoutMs = parseDuration(flagValue(head, '--timeout') ?? '2m');
  if (!timeoutMs || !Number.isSafeInteger(timeoutMs)) return errResult('Invalid --timeout', 2);
  const target = await terminalTarget(scope, deps);
  if ('exitCode' in target) return target;
  const created = await productRequest<{ ok?: boolean; value?: TerminalRow }>('POST', '/api/v1/terminals', {
    deps, body: { ...target, title: flagValue(head, '--title'), command, prompt: command, profile: 'shell' }
  });
  if (!created.ok) return created.result;
  const row = created.data?.value;
  const matches = (session: TerminalRow) => session.projectId === target.projectId
    && (!target.hostId || session.hostId === target.hostId)
    && (!target.workspace || session.workspaceEnvironmentId === target.workspace.environmentId);
  if (!row?.id || !matches(row) || created.data.ok === false) {
    return errResult(`Server did not confirm the requested target for terminal ${row?.id ?? '(unknown)'}. Inspect terminal list before retrying.`);
  }
  if (run) return waitForTerminal(row.id, matches, timeoutMs, json, deps, { run: true, waitExit: true });
  return renderOrJson(json, created.data, `${formatSession(row)}\n`);
}

export async function runTerminalCommand(
  subcommand: string | undefined,
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  if (subcommand === 'preview') return runPreviewCommand(rest[0], rest.slice(1), json, deps);
  if (subcommand === 'create' || subcommand === 'run') return launchTerminal(subcommand === 'run', rest, json, deps);
  const action = !subcommand || subcommand === 'ls' ? 'list' : subcommand === 'inspect' ? 'show' : subcommand;
  if (!['list', 'show', 'output', 'wait', 'send', 'close'].includes(action)) {
    return errResult(`unknown terminal command '${subcommand}'. Try list, create, run, show, inspect, output, wait, send, close, preview.`, 2);
  }
  const flags = [...terminalScopeFlags];
  if (action === 'output') flags.push('--tail-bytes');
  if (action === 'wait') flags.push('--timeout', '--contains');
  if (action === 'send') flags.push('--text');
  const invalid = validateTargetFlags(rest, flags.filter(flag => flag !== '--text'));
  if (invalid) return invalid;
  const texts = rest.filter(token => token === '--text' || token.startsWith('--text='));
  if (texts.length && (texts.length !== 1 || !flagValue(rest, '--text'))) return errResult('Specify --text once with a value', 2);
  const positional = stripFlags(rest, flags, action === 'wait' ? ['--remote', '--exit'] : ['--remote']);
  const id = positional[0];
  if (id === '.' || id === '..' || positional.some(token => token.startsWith('--')) || (action === 'list' ? positional.length > 0
    : !id || (positional.length > 1 && (action !== 'send' || flagValue(rest, '--text'))))) {
    return errResult(`Invalid terminal ${action} arguments${action === 'list' ? '' : '; expected <id>'}`, 2);
  }
  const scope = terminalScope(rest);
  const remoteHosts = new Set<string>();
  if (scope.remote) {
    const hosts = await productRequest<Array<{ id: string; isPrimary: boolean; status: string }>>('GET', '/api/v1/hosts', { deps });
    if (!hosts.ok) return hosts.result;
    if (!Array.isArray(hosts.data)) return errResult('Invalid host list');
    for (const host of hosts.data) {
      if (host?.isPrimary === false && host.id && (host.status === 'connected' || !['send', 'close'].includes(action))) {
        remoteHosts.add(host.id);
      }
    }
    if (scope.hostId && !remoteHosts.has(scope.hostId)) return errResult('Requested host is not an available non-primary host');
  }
  const matches = (row: TerminalRow) => (!scope.projectId || row.projectId === scope.projectId)
    && (!scope.environmentId || row.workspaceEnvironmentId === scope.environmentId)
    && (!scope.hostId || row.hostId === scope.hostId)
    && (!scope.remote || remoteHosts.has(row.hostId ?? ''));
  if (action === 'list') {
    const listed = await productRequest<unknown>('GET', '/api/v1/terminals', { deps });
    if (!listed.ok) return listed.result;
    const sessions = sessionsFrom(listed.data)?.filter(matches);
    if (!sessions) return errResult('Invalid terminal list');
    return renderOrJson(json, sessions, sessions.map(formatSession).join('\n') || 'No terminals');
  }
  if (action === 'wait') {
    const timeoutRaw = flagValue(rest, '--timeout') ?? '2m';
    const timeoutMs = parseDuration(timeoutRaw);
    if (!timeoutMs || !Number.isSafeInteger(timeoutMs)) return errResult(`invalid --timeout '${timeoutRaw}'`, 2);
    const contains = flagValue(rest, '--contains');
    return waitForTerminal(id, matches, timeoutMs, json, deps, { contains, waitExit: hasFlag(rest, '--exit') || !contains });
  }
  if (action === 'show' || scope.remote || scope.projectId || scope.hostId || scope.environmentId) {
    const shown = await readSession(id, matches, deps);
    if (!shown.ok) return shown.result;
    const { row } = shown;
    if (action === 'show') return renderOrJson(json, row, subcommand === 'inspect' ? JSON.stringify(row, null, 2) : formatSession(row));
  }
  const base = `/api/v1/terminals/${encodeURIComponent(id)}`;
  if (action === 'output') {
    const output = await productRequest<{ text?: string }>('GET', `${base}/output`, {
      deps, query: { tailBytes: flagValue(rest, '--tail-bytes') }
    });
    if (!output.ok) return output.result;
    return renderOrJson(json, output.data, output.data.text ?? '');
  }
  if (action === 'send') {
    const text = flagValue(rest, '--text') ?? positional.slice(1).join(' ').trim();
    if (!text) return errResult('terminal send requires <id> and --text', 2);
    const sent = await productRequest<unknown>('POST', `${base}/input`, { deps, body: { data: text } });
    if (!sent.ok) return sent.result;
    return renderOrJson(json, sent.data, 'ok');
  }
  const closed = await productRequest<unknown>('POST', `${base}/close`, { deps, body: {} });
  if (!closed.ok) return closed.result;
  return renderOrJson(json, closed.data, `${id} closed`);
}

export async function runTermListAlias(
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  const result = await runTerminalCommand('list', rest, json, deps);
  return deprecation('`zcc term` is deprecated; use `zcc terminal`', result);
}

export async function runTermCloseAlias(
  id: string | undefined,
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  const result = await runTerminalCommand('close', id ? [id] : [], json, deps);
  return deprecation('`zcc term close` is deprecated; use `zcc terminal close`', result);
}
