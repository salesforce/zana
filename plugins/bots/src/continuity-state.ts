import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, type Bot, type BotRoutine } from './model.js';
import { keyHash, type History } from './owner-state.js';
import { isGmailMonitor } from './gmail.js';
import { sanitizeVisibleText, type TranscriptRow } from './monitor.js';
import { sharedNotes, type SharedNote } from './continuity-memory.js';
import type { ContinuityView } from './continuity-types.js';
import { zonedCronMatches } from './cron.js';

export type Submission = NonNullable<ContinuityView['pending']>;
type Display = ContinuityView['items'][number];
export type Entry = Pick<Display, 'id' | 'kind' | 'createdAt' | 'updatedAt' | 'status' | 'reason'> & {
  epoch?: number;
  payload: string;
  digest: string;
  result?: string;
  receipt?: string;
};
export interface Authority {
  assistantId: string;
  deviceId: string;
  now: number;
  ownerId: string | null;
  epoch: number;
  expiresAt: number;
  active: boolean;
  activated: boolean;
  paused: boolean;
  retired: boolean;
  returnMode: 'automatic' | 'manual';
  drainingTo: string | null;
  devices: ContinuityView['devices'];
  revision: number;
  snapshot: string | null;
  items: Entry[];
  events: ContinuityView['events'];
  item?: Entry;
}
export type Schedule = Pick<
  BotRoutine,
  | 'id'
  | 'name'
  | 'kind'
  | 'cron'
  | 'timezone'
  | 'runAt'
  | 'prompt'
  | 'topicThreadId'
  | 'lastRunAt'
  | 'waitingForMachineAt'
>;
export interface Checkpoint {
  version: 1;
  assistantId: string;
  source: string;
  homeId: string;
  homeHost?: string;
  since: number;
  personality: string;
  provider: 'codex' | 'claude-code' | 'none';
  notes: SharedNote[];
  blocked: string[];
  conversations: Array<{ id: string; title: string; lines: string[] }>;
  schedules: Schedule[];
}
export interface Payload {
  message: string;
  title: string;
  topicId?: string;
  runAt?: number;
  path?: string;
  routineId?: string;
}
export type Result = { text: string; deviceId: string; quiet?: boolean; reviewed?: boolean };

export function invalid(message = 'Check the current Super Zana status and try again.'): never {
  throw new BotValidationError(message);
}
export function bounded(value: unknown, max = 4000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    return invalid('Invalid failover request.');
  return value;
}
export const hash = (...args: unknown[]) => keyHash(JSON.stringify(args));

export function unpack(state: Authority): Checkpoint {
  const data = JSON.parse(bounded(state.snapshot, 750 * 1024)) as Checkpoint;
  if (
    data.version !== 1 ||
    data.assistantId !== state.assistantId ||
    !data.source ||
    !Number.isSafeInteger(data.since) ||
    !['codex', 'claude-code', 'none'].includes(data.provider) ||
    !Array.isArray(data.schedules) ||
    data.schedules.length > 20 ||
    !Array.isArray(data.conversations) ||
    data.conversations.length > 61 ||
    !Array.isArray(data.notes) ||
    data.notes.length > 64 ||
    !Array.isArray(data.blocked) ||
    data.conversations[0]?.id !== data.homeId
  )
    return invalid();
  return data;
}
export function pack(data: Checkpoint) {
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > 740 * 1024)
    return invalid('The assistant checkpoint exceeds the protected synchronization limit.');
  return json;
}

export async function initialCheckpoint(
  zcc: ZccPluginApi,
  history: History,
  bot: Bot,
  state: Authority,
  approved: string[] = []
): Promise<Checkpoint> {
  if (!bot.instanceId || !bot.isPrimaryAssistant || !bot.mainThreadId || !zcc.sdk.threads.postMessageOnce)
    return invalid();
  const home = await zcc.sdk.threads.get({ threadId: bot.mainThreadId });
  if (
    !home ||
    home.deletedAt != null ||
    home.archivedAt != null ||
    home.originPluginId !== zcc.pluginId ||
    home.projectId !== bot.projectId ||
    (bot.hostId && home.hostId !== bot.hostId) ||
    home.status !== 'idle'
  )
    return invalid('Open Zana Home and wait for it to finish before activating failover.');
  const original = bot.providerId ?? home.providerId;
  const selected = original === 'codex' || original === 'claude-code' ? original : 'none';
  const profile: Checkpoint = {
    version: 1,
    assistantId: state.assistantId,
    source: bot.instanceId,
    homeId: home.id,
    homeHost: home.hostId,
    since: state.now,
    provider: selected as Checkpoint['provider'],
    personality: sanitizeVisibleText(bot.personality),
    conversations: [],
    blocked: [],
    schedules: [],
    notes: await sharedNotes(zcc, bot)
  };
  // Start with recent, visible context only. Never export native events, bearer
  // material, jobs' instructions, invisible attachments or a provider session.
  if (selected === 'none')
    profile.blocked.push('Reminders only. Set a supported Codex or Claude provider before enrolling for text tasks.');
  const sources = [
    { id: home.id, title: 'Home' },
    ...(bot.topics ?? []).flatMap((t) => (t.threadId ? [{ id: t.threadId, title: t.title }] : []))
  ];
  let remaining = 260 * 1024;
  for (const source of sources) {
    const thread = source.id === home.id ? home : await zcc.sdk.threads.get({ threadId: source.id });
    if (!thread || thread.deletedAt != null || thread.archivedAt != null) continue;
    if (thread.status !== 'idle' && thread.status !== 'error')
      return invalid('Wait for all conversations to finish before activating failover.');
    if (thread.projectId !== bot.projectId || thread.hostId !== home.hostId || thread.originPluginId !== zcc.pluginId)
      continue;
    const page = (await history.thread(bot, { threadId: thread.id, limit: 10 })) as { rows: TranscriptRow[] };
    const lines: string[] = [];
    for (const row of [...page.rows].reverse()) {
      const line = row.role + ' · ' + sanitizeVisibleText(row.text).slice(0, 1800);
      const size = Buffer.byteLength(JSON.stringify(line));
      if (size > remaining) break;
      remaining -= size;
      lines.unshift(line);
    }
    profile.conversations.push({ id: thread.id, title: sanitizeVisibleText(source.title).slice(0, 150), lines });
  }
  for (const r of bot.routines.filter((r) => r.enabled)) {
    if ((r.kind ?? 'agent') === 'agent' && !isGmailMonitor(bot, r) && !approved.includes(r.id)) {
      profile.blocked.push(
        r.name + ' · The original agent routine is paused. It was not approved for text-only work.'
      );
      continue;
    }
    if (
      isGmailMonitor(bot, r) ||
      r.kind === 'price' || r.kind === 'program' ||
      (selected === 'none' && r.kind !== 'reminder') ||
      (r.topicThreadId && !profile.conversations.some((c) => c.id === r.topicThreadId)) ||
      (r.topicExecution && (r.topicExecution.providerId !== selected || r.topicExecution.hostId !== home.hostId))
    ) {
      profile.blocked.push(r.name + ' · Needs its original connector or execution context.');
      continue;
    }
    const { id, name, kind, cron, timezone, runAt, prompt, topicThreadId, lastRunAt, waitingForMachineAt } = r;
    profile.schedules.push({
      id,
      name,
      kind,
      cron,
      timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      runAt,
      prompt: sanitizeVisibleText(prompt),
      topicThreadId,
      lastRunAt,
      waitingForMachineAt
    });
  }
  return profile;
}

export async function authorizedConversation(
  zcc: Pick<ZccPluginApi, 'sdk' | 'pluginId'>,
  bot: Bot,
  profile: Checkpoint,
  id: string
) {
  if (!profile.conversations.some((row) => row.id === id)) return false;
  if (id === profile.homeId ? bot.mainThreadId !== id : !bot.topics?.some((t) => t.threadId === id)) return false;
  const thread = await zcc.sdk.threads.get({ threadId: id });
  if (
    !thread ||
    thread.id !== id ||
    thread.deletedAt != null ||
    thread.archivedAt != null ||
    thread.originPluginId !== zcc.pluginId ||
    thread.projectId !== bot.projectId ||
    (profile.homeHost && thread.hostId !== profile.homeHost)
  )
    return false;
  const meta = await zcc.sdk.threads.getPluginMetadata({ threadId: id });
  return (
    (meta.botId === undefined || meta.botId === bot.id) &&
    (meta.botInstanceId === undefined || meta.botInstanceId === bot.instanceId)
  );
}

export function payloadOf(item: Entry): Payload {
  const body = JSON.parse(bounded(item.payload, 48000)) as Payload;
  if (!body || hash(item.payload) !== item.digest) return invalid();
  if (
    item.kind === 'event' &&
    (Object.keys(body).some((k) => k !== 'title' && k !== 'message') ||
      !['Gmail update', 'Slack update', 'Webhook update', 'Child job result'].includes(body.title))
  )
    return invalid();
  bounded(body.message, 8100);
  bounded(body.title, 200);
  if (body.runAt !== undefined && (!Number.isSafeInteger(body.runAt) || body.runAt < 0)) return invalid();
  return body;
}
export function resultOf(item: Entry): Result | undefined {
  if (item.status !== 'completed') return;
  const result = JSON.parse(bounded(item.result, 48000)) as Result;
  bounded(result.text, 8100);
  bounded(result.deviceId, 128);
  return result;
}

export function display(item: Entry): Display {
  const { id, kind, status, createdAt, updatedAt } = item;
  const payload = payloadOf(item);
  const result = resultOf(item);
  return {
    id,
    kind,
    status,
    createdAt,
    updatedAt,
    title: sanitizeVisibleText(payload.title),
    runAt: payload.runAt,
    topicId: payload.topicId,
    message: payload.routineId ? undefined : sanitizeVisibleText(payload.message),
    result: result && sanitizeVisibleText(result.text),
    deviceId: result?.deviceId,
    ...(status === 'review' && {
      reason: 'Outcome unconfirmed. Check the original result before resolving this item.'
    })
  };
}

export function submission(input: Record<string, unknown>, profile: Checkpoint): Submission {
  const requestId = bounded(input.requestId, 36);
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId))
    return invalid('Use a unique assignment request ID.');
  const kind = input.kind ?? 'assignment';
  if (kind !== 'message' && kind !== 'assignment' && kind !== 'reminder') return invalid();
  if (kind !== 'reminder' && profile.provider === 'none')
    return invalid('This installation only supports reminders.');
  const message = bounded(input.message).trim();
  const next: Submission = { requestId, message, kind };
  if (input.topicId !== undefined) {
    if (!profile.conversations.some((c) => c.id === input.topicId))
      return invalid('Choose an enrolled conversation.');
    next.topicId = bounded(input.topicId, 256);
  }
  if (input.runAt !== undefined) {
    if (!Number.isSafeInteger(input.runAt) || Number(input.runAt) < 0) return invalid();
    next.runAt = Number(input.runAt);
  }
  if (kind === 'reminder' && !next.runAt) return invalid('Choose a reminder time.');
  if (input.path !== undefined) {
    const path = bounded(input.path, 512);
    if (kind !== 'assignment' || !/^([\w-][\w .-]*\/)*[\w-][\w .-]*\.(txt|md|log|json)$/i.test(path))
      return invalid('Choose a relative text file in the approved Project.');
    next.path = path;
  }
  return next;
}

export function enqueue(id: string, kind: Entry['kind'], body: Payload) {
  const payload = JSON.stringify(body);
  return { op: 'enqueue', id, kind, payload, digest: hash(payload) };
}
export function assignment(profile: Checkpoint, s: Submission) {
  const { message, topicId, path, runAt, kind } = s;
  const title = kind === 'reminder' ? 'Reminder' : kind === 'message' ? 'Conversation' : 'Independent assignment';
  return enqueue(hash('request', profile.assistantId, s.requestId), kind, { message, title, topicId, path, runAt });
}

/** One pending occurrence per schedule. Use coordinator UTC, the saved
 * time zone and a permanent occurrence ID independent of lease and process. */
export function dueWork(profile: Checkpoint, state: Authority) {
  const minute = Math.floor(state.now / 60000) * 60000;
  const seen = new Map<string, number>();
  const pending = new Set<string>();
  for (const entry of state.items) {
    const { routineId, runAt } = payloadOf(entry);
    if (!routineId || runAt === undefined) continue;
    seen.set(routineId, Math.max(seen.get(routineId) ?? 0, runAt));
    if (['queued', 'claimed', 'dispatched', 'review'].includes(entry.status)) pending.add(routineId);
  }
  for (const r of profile.schedules) {
    if (pending.has(r.id)) continue;
    const previous = Math.max(r.lastRunAt ?? 0, seen.get(r.id) ?? 0);
    let due =
      r.waitingForMachineAt !== undefined && r.waitingForMachineAt > previous ? r.waitingForMachineAt : r.runAt;
    if (due === undefined) {
      // Look back one day at most and coalesce missed periodic checks.
      const lower = Math.max(profile.since, previous, minute - 24 * 60 * 60000);
      for (let ms = minute; ms > lower; ms -= 60000) {
        if (zonedCronMatches(r.cron, new Date(ms), r.timezone!)) {
          due = ms;
          break;
        }
      }
    }
    if (due === undefined || due > state.now || due <= previous) continue;
    return enqueue(hash('routine', profile.assistantId, r.id, due), r.kind === 'reminder' ? 'reminder' : 'routine', {
      routineId: r.id,
      runAt: due,
      message: r.prompt,
      title: r.name,
      topicId: r.topicThreadId
    });
  }
}
