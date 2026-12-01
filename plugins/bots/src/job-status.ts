import type { PluginSdkThreadEventRow, PluginSdkThreads } from '@zana-ai/zcc-plugin-sdk/server';
import { ACTIVE_STATUSES } from './activity.js';
import { BotValidationError } from './model.js';

export function unrelatedJob() {
  return new BotValidationError('No retained background job with this ID belongs to this conversation.');
}
const MAX_OUTPUT = 4_000;
const MAX_FILES = 16;
// Some hosts store lifecycle rows as "turn.completed" while native payloads use "turn/completed".
const JOB_EVENTS = ['turn/started', 'turn/completed', 'turn/failed', 'item/completed', 'system/thread/interrupted', 'client/turn/requested']
  .flatMap(type => [type, type.replaceAll('/', '.')]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function expectedPaths(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8 || !value.every(path =>
    typeof path === 'string' && path.length <= 512 && !/[\\\x00-\x1f]/.test(path) && !/^[a-z]:/i.test(path) &&
    path.split('/').every(part => part && part !== '..' && part !== '.'))) {
    throw new BotValidationError('Use up to eight relative file paths in the job’s thread storage.');
  }
  return [...new Set<string>(value)];
}

function finalResult(status: string, rows: PluginSdkThreadEventRow[]) {
  const empty = { output: null, outputTruncated: false };
  if (ACTIVE_STATUSES.has(status)) return { result: 'running', ...empty };
  if (status === 'error') return { result: 'failed', ...empty };
  const root = rows.flatMap(row => {
    const envelope = record(row.payload);
    const event = record(envelope.event ?? envelope);
    const item = record(event.item);
    if (envelope.parentToolCallId || event.parentToolCallId || item.parentToolCallId) return [];
    const scope = record(event.scope);
    return [{ type: row.type.replaceAll('.', '/'), event, item, id: scope.kind === 'turn' && typeof scope.turnId === 'string' ? scope.turnId : undefined }];
  });
  const latestStart = root.find(row => row.type === 'turn/started');
  let turnId: string | undefined;
  let sawLaterItem = false;
  for (const row of root) {
    if (!turnId) {
      if (row.type === 'system/thread/interrupted') return { result: 'interrupted', ...empty };
      if (row.type === 'client/turn/requested' && record(row.event.target).kind === 'steer') continue;
      if (latestStart?.id && row.id && latestStart.id !== row.id) continue;
      if (row.type === 'turn/failed') return { result: 'failed', ...empty };
      if (row.type === 'turn/completed') {
        if (row.event.status === 'failed' || row.event.status === 'interrupted') return { result: row.event.status, ...empty };
        if (row.event.status === 'completed' && row.id) { turnId = row.id; continue; }
      }
      // An item/start after an old terminal event cannot be a final from that older turn.
      break;
    }
    if (row.type === 'turn/started' || row.type === 'client/turn/requested') break;
    if (row.id !== turnId) continue;
    if (row.type !== 'item/completed') continue;
    // Older hosts omit phase. Only a turn's last completed item can be its unlabelled final message.
    const finalPhase = row.item.phase === 'final_answer' || (row.item.phase == null && !sawLaterItem);
    if (row.item.type === 'agentMessage' && finalPhase && typeof row.item.text === 'string' && row.item.text.trim()) {
      const text = row.item.text.trim();
      return { result: 'completed', output: text.slice(0, MAX_OUTPUT), outputTruncated: text.length > MAX_OUTPUT };
    }
    sawLaterItem = true;
  }
  return { result: 'unconfirmed', ...empty };
}

export async function readJobStatus(threads: PluginSdkThreads, pluginId: string, originId: string, threadId: string, expectedFiles?: unknown) {
  const expected = expectedPaths(expectedFiles);
  const [origin, child] = await Promise.all([threads.get({ threadId: originId }), threads.get({ threadId })]);
  if (!origin || origin.id !== originId || origin.originPluginId !== pluginId || origin.deletedAt != null ||
      !child || child.id !== threadId || child.originPluginId !== pluginId || child.parentThreadId !== originId ||
      child.projectId !== origin.projectId || child.visibility !== 'hidden' || child.originKind === 'fork' || child.deletedAt != null) throw unrelatedJob();

  const [rows, listing] = await Promise.all([
    child.status === 'idle' ? threads.events.list({ threadId, order: 'desc', limit: 120, types: JOB_EVENTS }).catch(() => []) : [],
    threads.storageFiles?.list({ threadId }).catch(() => null) ?? null
  ]);
  const files = listing?.files.map(file => file.path) ?? [];
  return {
    threadId, nativeStatus: child.status, archived: child.archivedAt != null, ...finalResult(child.status, rows),
    files: listing ? files.filter(path => path.length <= 512).slice(0, MAX_FILES) : null,
    filesTruncated: listing ? listing.truncated || files.length > MAX_FILES || files.some(path => path.length > 512) : null,
    ...(expected.length && { expectedFiles: expected.map(path => ({
      path, status: files.includes(path) ? 'present' : !listing || listing.truncated ? 'unverified' : 'absent'
    })) })
  };
}
