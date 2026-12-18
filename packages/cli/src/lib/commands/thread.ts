import { deprecation, errResult, type CliResult } from '../cli-result.js';
import { callControlPlane } from '../control-client.js';
import { flagValue, hasFlag, splitSentinel, stripFlags } from '../flag-parse.js';
import { resolveHostSource, resolveReuse, validateTargetFlags } from './environment-target.js';
import {
  productRequest,
  renderOrJson,
  resolveServerUrl,
  sleepMs,
  type ProductHttpDeps
} from '../product-http.js';
import {
  NOTIFICATION_LEVEL_LABELS,
  OWN_NOTIFICATION_LEVELS,
  describeNotificationSource,
  isOwnNotificationLevel,
  type ThreadNotificationState
} from '@zana-ai/zcc-domain';
import {
  ControlError,
  ProductHttpClient,
  spawnThread as sdkSpawnThread,
  callerThreadId,
  exitCodeForControlError,
  waitForThreadStatus,
  type PermissionMode
} from '@zana-ai/zcc-control';

interface ThreadRow {
  id: string;
  projectId?: string;
  status?: string;
  title?: string | null;
  providerId?: string;
  hostId?: string;
  environmentId?: string | null;
  parentThreadId?: string | null;
  archivedAt?: number | null;
  activity?: { activeBackgroundCommandCount?: number };
}

function formatThread(row: ThreadRow): string {
  const title = row.title?.trim() || '(untitled)';
  return `${row.id}\t${row.status ?? '?'}\t${row.projectId ?? '-'}\t${title}`;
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

type WaitUntil = 'turn' | 'quiet';

async function waitForThread(
  id: string,
  timeoutMs: number,
  json: boolean,
  deps: ProductHttpDeps | undefined,
  until: WaitUntil
): Promise<CliResult> {
  const http = new ProductHttpClient(resolveServerUrl(deps), {
    fetchImpl: deps?.fetchImpl,
    nowMs: deps?.nowMs ?? (() => Date.now()),
    sleep: deps?.sleep ?? ((ms) => sleepMs(ms, deps))
  });
  try {
    const row = await waitForThreadStatus(http, id, {
      until: until === 'quiet' ? 'quiet' : 'idle',
      timeoutMs,
      onInteraction: 'fail'
    });
    return renderOrJson(json, row, `${id} ${row.status ?? ''}\n`);
  } catch (error) {
    if (error instanceof ControlError && error.code === 'TIMEOUT') {
      return {
        exitCode: 124,
        stdout: '',
        stderr: `Error: timed out waiting for thread ${id}; it is still running\n`
      };
    }
    if (error instanceof ControlError) {
      return errResult(error.message, exitCodeForControlError(error));
    }
    throw error;
  }
}

async function spawnThreadCommand(
  args: string[],
  json: boolean,
  deps: ProductHttpDeps | undefined,
  dataDir: string
): Promise<CliResult> {
  const { head, tail } = splitSentinel(args);
  const wait = hasFlag(head, '--wait');
  const detach = hasFlag(head, '--detach');
  if (wait && detach) return errResult('--wait and --detach are mutually exclusive', 2);
  const timeoutRaw = flagValue(head, '--timeout') ?? '5m';
  const timeoutMs = parseDuration(timeoutRaw);
  if (timeoutMs === undefined) return errResult(`invalid --timeout '${timeoutRaw}'`, 2);
  const extraFlags = [
    '--project', '--prompt', '--provider', '--model', '--host', '--permission-mode', '--title', '--timeout',
    '--acp-mode', '--reasoning-level', '--visibility', '--parent', '--environment'
  ];
  const invalid = validateTargetFlags(head, ['--project', '--host', '--environment']);
  if (invalid) return invalid;
  const positional = stripFlags(head, extraFlags, ['--wait', '--detach', '--json', '--remote']);
  const unknown = positional.find(token => token.startsWith('--'));
  if (unknown) return errResult(`Unknown thread spawn option ${unknown}; use -- before literal prompt text`, 2);
  const projectId = flagValue(head, '--project') ?? positional[0];
  const promptFromFlag = flagValue(head, '--prompt');
  const promptParts = tail.length > 0
    ? tail
    : promptFromFlag
      ? [promptFromFlag]
      : positional.slice(projectId && positional[0] === projectId ? 1 : (flagValue(head, '--project') ? 0 : 1));
  const prompt = promptParts.join(' ').trim();
  if (!projectId) return errResult('thread spawn requires --project <id> (or a project positional)', 2);
  if (!prompt) return errResult('thread spawn requires --prompt or a prompt positional', 2);
  const permissionModeRaw = flagValue(head, '--permission-mode');
  if (permissionModeRaw && permissionModeRaw !== 'accept-edits' && permissionModeRaw !== 'auto' && permissionModeRaw !== 'full') {
    return errResult(`invalid --permission-mode '${permissionModeRaw}'`, 2);
  }
  const visibilityRaw = flagValue(head, '--visibility');
  if (visibilityRaw && visibilityRaw !== 'visible' && visibilityRaw !== 'hidden') {
    return errResult(`invalid --visibility '${visibilityRaw}'`, 2);
  }
  const target = { projectId, hostId: flagValue(head, '--host'), remote: hasFlag(head, '--remote') };
  const environmentId = flagValue(head, '--environment');
  const reuse = environmentId ? await resolveReuse(target, environmentId, deps) : undefined;
  if (reuse && 'exitCode' in reuse) return reuse;
  if (reuse) target.hostId = reuse.hostId;
  const source = await resolveHostSource(target, deps);
  if ('exitCode' in source) return source;
  const http = new ProductHttpClient(resolveServerUrl(deps), {
    fetchImpl: deps?.fetchImpl,
    nowMs: deps?.nowMs ?? (() => Date.now()),
    sleep: deps?.sleep ?? ((ms) => sleepMs(ms, deps))
  });
  try {
    const handle = await sdkSpawnThread(http, {
      projectId,
      prompt,
      providerId: flagValue(head, '--provider') ?? 'claude-code',
      model: flagValue(head, '--model'),
      acpMode: flagValue(head, '--acp-mode'),
      hostId: target.hostId,
      projectSourceId: source.projectSourceId,
      environment: reuse?.environment,
      permissionMode: permissionModeRaw as PermissionMode | undefined,
      reasoningLevel: flagValue(head, '--reasoning-level'),
      visibility: visibilityRaw as 'visible' | 'hidden' | undefined,
      parentThreadId: flagValue(head, '--parent'),
      title: flagValue(head, '--title')
    }, { runId: 'operator', dataDir, tagged: false });
    const row = handle.snapshot();
    if (target.hostId && (row.hostId !== target.hostId || row.projectId !== projectId
      || (environmentId && row.environmentId !== environmentId))) {
      return errResult(`Server did not confirm the requested target for thread ${row.id}. It may be running; inspect it before retrying.`);
    }
    if (!wait) {
      return renderOrJson(json, row, `${row.id}\t${row.status ?? 'starting'}\n`);
    }
    const waited = await handle.wait({ until: 'idle', timeoutMs, onInteraction: 'fail' });
    return renderOrJson(json, waited, `${waited.id}\t${waited.status ?? ''}\n`);
  } catch (error) {
    if (error instanceof ControlError && error.code === 'TIMEOUT') {
      return {
        exitCode: 124,
        stdout: '',
        stderr: `Error: timed out waiting for thread; it is still running\n`
      };
    }
    if (error instanceof ControlError) {
      return errResult(error.message, exitCodeForControlError(error));
    }
    throw error;
  }
}

interface BackgroundCommandRow {
  itemId?: string;
  id?: string;
  description?: string;
  taskType?: string;
}

function formatBackgroundCommand(row: BackgroundCommandRow): string {
  const id = row.itemId ?? row.id ?? '?';
  const taskType = row.taskType ?? '?';
  const description = row.description?.trim() || '(no description)';
  return `${id}\t${taskType}\t${description}`;
}

const BACKGROUND_POLL_MS = 1000;

/** Wait until none of `itemIds` is still listed as running in the thread. */
async function waitForBackgroundItemsGone(
  id: string,
  itemIds: readonly string[],
  timeoutMs: number,
  json: boolean,
  deps: ProductHttpDeps | undefined
): Promise<CliResult> {
  const nowMs = deps?.nowMs ?? (() => Date.now());
  const sleep = deps?.sleep ?? ((ms: number) => sleepMs(ms, deps));
  const deadline = nowMs() + timeoutMs;
  for (;;) {
    const timeline = await productRequest<{
      activeBackgroundCommands?: BackgroundCommandRow[];
      activeWorkflows?: BackgroundCommandRow[];
    }>('GET', `/api/v1/threads/${encodeURIComponent(id)}/timeline`, { deps, query: { summaryOnly: 'true' } });
    if (!timeline.ok) return timeline.result;
    const running = [...(timeline.data.activeBackgroundCommands ?? []), ...(timeline.data.activeWorkflows ?? [])]
      .filter((row) => row.itemId !== undefined && itemIds.includes(row.itemId));
    if (running.length === 0) return renderOrJson(json, { threadId: id, stopped: itemIds }, `${itemIds.join(' ')} stopped\n`);
    if (nowMs() >= deadline) {
      return {
        exitCode: 124,
        stdout: '',
        stderr: `Error: timed out waiting for ${running.map((row) => row.itemId).join(' ')} to stop\n`
      };
    }
    await sleep(BACKGROUND_POLL_MS);
  }
}

async function runThreadBackground(
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  const force = hasFlag(rest, '--force');
  const timeoutRaw = flagValue(rest, '--timeout') ?? '2m';
  const positional = stripFlags(rest, ['--timeout'], ['--force']);
  const action = positional[0];
  const id = positional[1];
  const itemIds = positional.slice(2);
  if (action !== 'list' && action !== 'stop') {
    return errResult('thread background requires list or stop <threadId>', 2);
  }
  if (!id) return errResult(`thread background ${action} requires a <threadId>`, 2);

  if (action === 'list') {
    const timeline = await productRequest<{
      activeBackgroundCommands?: BackgroundCommandRow[];
    }>(
      'GET',
      `/api/v1/threads/${encodeURIComponent(id)}/timeline`,
      { deps, query: { summaryOnly: 'true' } }
    );
    if (!timeline.ok) return timeline.result;
    const commands = timeline.data.activeBackgroundCommands ?? [];
    if (json) return renderOrJson(true, commands, '');
    if (commands.length === 0) return renderOrJson(false, commands, 'No background commands\n');
    return renderOrJson(false, commands, `${commands.map(formatBackgroundCommand).join('\n')}\n`);
  }

  if (force) {
    if (itemIds.length > 0) {
      return errResult('--force stops the whole thread; it cannot be combined with item ids', 2);
    }
    const stopped = await productRequest<unknown>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/stop`,
      { deps, body: {} }
    );
    if (!stopped.ok) return stopped.result;
    return renderOrJson(json, stopped.data, `${id} stopped\n`);
  }

  const timeoutMs = parseDuration(timeoutRaw);
  if (timeoutMs === undefined) return errResult(`invalid --timeout '${timeoutRaw}'`, 2);
  const timeline = await productRequest<{
    activeBackgroundCommands?: BackgroundCommandRow[];
  }>(
    'GET',
    `/api/v1/threads/${encodeURIComponent(id)}/timeline`,
    { deps, query: { summaryOnly: 'true' } }
  );
  if (!timeline.ok) return timeline.result;
  const commands = timeline.data.activeBackgroundCommands ?? [];
  if (commands.length === 0) {
    return renderOrJson(json, commands, 'No background commands\n');
  }
  // The server stops each task through the provider and asks the agent only
  // for the ones the provider cannot stop.
  const stopped = await productRequest<{ stopped?: string[]; requested?: string[] }>(
    'POST',
    `/api/v1/threads/${encodeURIComponent(id)}/background/stop`,
    { deps, body: itemIds.length > 0 ? { itemIds } : {} }
  );
  if (!stopped.ok) return stopped.result;
  if (itemIds.length > 0) return waitForBackgroundItemsGone(id, itemIds, timeoutMs, json, deps);
  return waitForThread(id, timeoutMs, json, deps, 'quiet');
}

export async function runThreadCommand(
  subcommand: string | undefined,
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps,
  dataDir = '.'
): Promise<CliResult> {
  if (!subcommand || subcommand === 'list' || subcommand === 'ls') {
    const projectId = flagValue(rest, '--project');
    const listed = await productRequest<{ threads: ThreadRow[] }>('GET', '/api/v1/threads', {
      deps,
      query: { projectId }
    });
    if (!listed.ok) return listed.result;
    const threads = listed.data.threads ?? [];
    if (json) return renderOrJson(true, threads, '');
    if (threads.length === 0) return renderOrJson(false, threads, 'No threads\n');
    return renderOrJson(false, threads, `${threads.map(formatThread).join('\n')}\n`);
  }

  if (subcommand === 'spawn') return spawnThreadCommand(rest, json, deps, dataDir);

  if (subcommand === 'show') {
    const id = rest[0];
    if (!id) return errResult('thread show requires a <threadId>', 2);
    const shown = await productRequest<{ thread: ThreadRow }>(
      'GET',
      `/api/v1/threads/${encodeURIComponent(id)}`,
      { deps }
    );
    if (!shown.ok) return shown.result;
    const row = shown.data.thread;
    return renderOrJson(
      json,
      row,
      `${formatThread(row)}\thost ${row.hostId ?? '-'}\tenv ${row.environmentId ?? '-'}\n`
    );
  }

  if (subcommand === 'log') {
    const id = rest[0];
    if (!id) return errResult('thread log requires a <threadId>', 2);
    const timeline = await productRequest<unknown>(
      'GET',
      `/api/v1/threads/${encodeURIComponent(id)}/timeline`,
      { deps }
    );
    if (!timeline.ok) return timeline.result;
    return renderOrJson(json, timeline.data, `${JSON.stringify(timeline.data, null, 2)}\n`);
  }

  if (subcommand === 'tell') {
    const id = rest[0];
    const message = rest.slice(1).join(' ').trim();
    if (!id || !message) return errResult('thread tell requires a <threadId> and a message', 2);
    const fromThreadId = callerThreadId();
    const sent = await productRequest<{ thread?: ThreadRow }>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/send`,
      { deps, body: { text: message, mode: 'auto', ...(fromThreadId ? { fromThreadId } : {}) } }
    );
    if (!sent.ok) return sent.result;
    const row = sent.data.thread;
    return renderOrJson(json, sent.data, row ? `${formatThread(row)}\n` : 'ok\n');
  }

  if (subcommand === 'wait') {
    const timeoutRaw = flagValue(rest, '--timeout') ?? '20m';
    const timeoutMs = parseDuration(timeoutRaw);
    if (timeoutMs === undefined) return errResult(`invalid --timeout '${timeoutRaw}'`, 2);
    const untilRaw = flagValue(rest, '--until') ?? 'turn';
    if (untilRaw !== 'turn' && untilRaw !== 'quiet') {
      return errResult("thread wait --until must be 'turn' or 'quiet'", 2);
    }
    const id = stripFlags(rest, ['--timeout', '--until'], [])[0];
    if (!id) return errResult('thread wait requires a <threadId>', 2);
    return waitForThread(id, timeoutMs, json, deps, untilRaw);
  }

  if (subcommand === 'background') {
    return runThreadBackground(rest, json, deps);
  }

  if (subcommand === 'stop') {
    const id = rest[0];
    if (!id) return errResult('thread stop requires a <threadId>', 2);
    const stopped = await productRequest<unknown>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/stop`,
      { deps, body: {} }
    );
    if (!stopped.ok) return stopped.result;
    return renderOrJson(json, stopped.data, `${id} stopped\n`);
  }

  if (subcommand === 'fork') {
    const id = rest[0];
    if (!id) return errResult('thread fork requires a <threadId>', 2);
    const forked = await productRequest<{ thread?: ThreadRow; value?: ThreadRow }>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/fork`,
      { deps, body: {} }
    );
    if (!forked.ok) return forked.result;
    const row = forked.data.thread ?? forked.data.value;
    return renderOrJson(json, forked.data, row ? `${formatThread(row)}\n` : 'ok\n');
  }

  if (subcommand === 'archive' || subcommand === 'unarchive') {
    const id = rest[0];
    if (!id) return errResult(`thread ${subcommand} requires a <threadId>`, 2);
    const done = await productRequest<unknown>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/${subcommand}`,
      { deps, body: {} }
    );
    if (!done.ok) return done.result;
    return renderOrJson(json, done.data, `${id} ${subcommand}d\n`);
  }

  if (subcommand === 'open') {
    const pathFlag = flagValue(rest, '--file');
    const sourceFlag = flagValue(rest, '--source');
    const lineFlag = flagValue(rest, '--line');
    const positional = stripFlags(rest, ['--file', '--source', '--line'], []);
    const id = positional[0];
    if (!id) return errResult('thread open requires a <threadId>', 2);
    if (sourceFlag && !pathFlag) return errResult('thread open --source requires --file', 2);
    if (lineFlag && !pathFlag) return errResult('thread open --line requires --file', 2);
    if (sourceFlag && sourceFlag !== 'workspace' && sourceFlag !== 'thread-storage') {
      return errResult("thread open --source must be 'workspace' or 'thread-storage'", 2);
    }
    const lineNumber = lineFlag ? Number(lineFlag) : null;
    if (lineFlag && (!Number.isInteger(lineNumber) || (lineNumber ?? 0) < 1)) {
      return errResult('thread open --line must be a positive integer', 2);
    }
    const opened = await productRequest<unknown>(
      'POST',
      `/api/v1/threads/${encodeURIComponent(id)}/open`,
      {
        deps,
        body: pathFlag
          ? {
              file: {
                source: sourceFlag === 'thread-storage' ? 'thread-storage' : 'workspace',
                path: pathFlag,
                lineNumber
              }
            }
          : {}
      }
    );
    if (!opened.ok) return opened.result;
    return renderOrJson(json, opened.data, `${id} opened\n`);
  }

  if (subcommand === 'notifications') {
    const id = rest[0];
    const level = rest[1];
    if (!id) return errResult('thread notifications requires a <threadId> [level]', 2);
    if (rest.length > 2) return errResult('thread notifications takes at most a <threadId> and a level', 2);
    if (level !== undefined && !isOwnNotificationLevel(level)) {
      return errResult(`thread notifications level must be one of ${OWN_NOTIFICATION_LEVELS.join(', ')}`, 2);
    }
    const path = `/api/v1/threads/${encodeURIComponent(id)}/notification-level`;
    const state = await productRequest<ThreadNotificationState>(
      level === undefined ? 'GET' : 'PUT',
      path,
      level === undefined ? { deps } : { deps, body: { level } }
    );
    if (!state.ok) return state.result;
    const { own, effective, source, defaultLevel, childLevel } = state.data;
    return renderOrJson(
      json,
      state.data,
      `${id}\t${effective}\t${NOTIFICATION_LEVEL_LABELS[effective]} (${describeNotificationSource(source)})\n` +
        `own ${own}\tdefault ${defaultLevel}\tchild default ${childLevel}\n`
    );
  }

  if (subcommand === 'interactions') {
    const id = rest[0];
    if (!id) return errResult('thread interactions requires a <threadId>', 2);
    if (rest[1] === 'respond') {
      const interactionId = rest[2];
      const raw = flagValue(rest, '--value');
      if (!interactionId || raw === undefined) return errResult('thread interactions <threadId> respond <interactionId> --value <JSON>', 2);
      let value: unknown;
      try { value = JSON.parse(raw); } catch { return errResult('--value must be JSON', 2); }
      const result = await callControlPlane({ dataDir, op: 'interaction.respond', args: { threadId: id, interactionId, value } });
      if (!result.ok) return errResult(result.message ?? 'Interaction refused', result.code === 'INTERACTION_REFUSED' ? 5 : 1);
      return renderOrJson(json, result.value, `${JSON.stringify(result.value, null, 2)}\n`);
    }
    const listed = await productRequest<unknown>(
      'GET',
      `/api/v1/threads/${encodeURIComponent(id)}/interactions`,
      { deps }
    );
    if (!listed.ok) return listed.result;
    return renderOrJson(json, listed.data, `${JSON.stringify(listed.data, null, 2)}\n`);
  }

  return errResult(
    `unknown thread command '${subcommand}'. Try list, spawn, show, log, tell, wait, background, stop, fork, archive, unarchive, open, interactions, notifications.`,
    2
  );
}

export async function runSpawnAlias(
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps,
  dataDir = '.'
): Promise<CliResult> {
  const result = await spawnThreadCommand(rest, json, deps, dataDir);
  return deprecation('`zcc run` is deprecated; use `zcc thread spawn`', result);
}

export async function runTellAlias(
  handle: string | undefined,
  message: string,
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  if (!handle || !message) return errResult('agent send requires <threadId> and a message', 2);
  const result = await runThreadCommand('tell', [handle, message], json, deps);
  return deprecation('`zcc agent send` is deprecated; use `zcc thread tell`', result);
}
