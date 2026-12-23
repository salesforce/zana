import type { PluginSdkThreadEventRow, PluginSdkThreadSummary, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, type Bot } from './model.js';
import type { BotJob } from './store.js';
import { authorizeThread, type ThreadKind } from './identity.js';

type Threads = ZccPluginApi['sdk']['threads'];

export interface MonitorRow {
  threadId: string;
  title: string;
  kind: ThreadKind;
  status: string;
  archived: boolean;
  at: number;
  hidden: boolean;
  parentThreadId?: string;
  routineId?: string;
}

export interface TranscriptRow {
  seq: number;
  role: 'user' | 'assistant' | 'bot' | 'system';
  text: string;
}

const HOST_PAGE = 50;
const MAX_HOST_PAGES = 4;
const METADATA_BATCH = 8;
const EVENT_BATCH = 200;
const MAX_EVENT_BATCHES = 3;
const MAX_TEXT = 8000;
const VISIBLE_EVENTS = ['client/turn/requested', 'item/completed', 'system/plugin/message', 'system/thread/interrupted'];
const FALLBACK_TITLES: Record<ThreadKind, string> = { home: 'Home', topic: 'Topic', job: 'Job', routine: 'Routine run', record: 'Record' };
const UNKNOWN_THREAD = 'Unknown thread for this bot.';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function clamp(value: number | undefined, fallback: number, max: number): number {
  return value === undefined ? fallback : Math.max(1, Math.min(max, Math.floor(value)));
}

type Seek = { createdAt: number; id: string };

function encodeCursor(bot: Bot, row: PluginSdkThreadSummary): string {
  if (row.createdAt === undefined) throw new BotValidationError('The host did not return a thread creation time.');
  return Buffer.from(JSON.stringify({ v: 2, i: bot.instanceId ?? bot.createdAt, k: row.id, t: row.createdAt })).toString('base64url');
}

function decodeCursor(bot: Bot, cursor: string | undefined): Seek | undefined {
  if (cursor === undefined) return;
  const invalid = () => new BotValidationError('Invalid monitor cursor. Start again from the first page.');
  if (!/^[a-z0-9_-]{1,512}$/i.test(cursor)) throw invalid();
  let parsed: Record<string, unknown>;
  try { parsed = record(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); } catch { throw invalid(); }
  if (parsed.v !== 2 || parsed.i !== (bot.instanceId ?? bot.createdAt) || typeof parsed.k !== 'string' ||
      !parsed.k || parsed.k.length > 256 || typeof parsed.t !== 'number' || !Number.isSafeInteger(parsed.t) || parsed.t < 0) throw invalid();
  return { createdAt: parsed.t, id: parsed.k };
}

function title(bot: Bot, thread: PluginSdkThreadSummary, kind: ThreadKind, jobTitle?: unknown): string {
  const prefix = `${bot.name} · `;
  // Older job titles and native fallback titles may be the first line of an internal prompt.
  if (kind === 'job') return (typeof jobTitle === 'string' && sanitizeVisibleText(jobTitle).slice(0, 80)) || FALLBACK_TITLES.job;
  const raw = (thread.title || (kind === 'routine' || thread.visibility === 'hidden' ? '' : thread.titleFallback) || '').trim();
  const text = raw.startsWith(prefix) ? raw.slice(prefix.length).trim() : raw;
  return sanitizeVisibleText(text).slice(0, 200) || FALLBACK_TITLES[kind];
}

/** Check both the recorded origin and any identity stamp, even for a registry-linked thread. */
async function kinds(threads: Threads, pluginId: string, bot: Bot, jobs: readonly BotJob[], rows: PluginSdkThreadSummary[]) {
  const metadata = await Promise.all(rows.map(row => row.originPluginId !== pluginId || row.deletedAt != null ? undefined
    : threads.getPluginMetadata({ threadId: row.id }).then(value => value as Record<string, unknown>)));
  return rows.map((thread, index) => ({ thread, metadata: metadata[index], kind: authorizeThread({ bot, jobs, thread, metadata: metadata[index], pluginId }) }));
}

/** One page of the bot's retained threads, newest first, including archived and hidden runs. */
export async function monitorThreads(threads: Threads, pluginId: string, bot: Bot, jobs: readonly BotJob[],
  args: { cursor?: string; limit?: number }): Promise<{ rows: MonitorRow[]; nextCursor: string | null }> {
  const limit = clamp(args.limit, 25, 50);
  let before = decodeCursor(bot, args.cursor);
  const rows: MonitorRow[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < MAX_HOST_PAGES; page++) {
    const listed = await threads.list({ originPluginId: pluginId, includeHidden: true, limit: HOST_PAGE, order: 'desc', before });
    for (let start = 0; start < listed.length; start += METADATA_BATCH) {
      const batch = listed.slice(start, start + METADATA_BATCH);
      const checked = await kinds(threads, pluginId, bot, jobs, batch);
      for (let index = 0; index < checked.length; index++) {
        const { thread, metadata, kind } = checked[index]!;
        if (kind && thread.deletedAt == null && !seen.has(thread.id)) {
          seen.add(thread.id);
          const routineId = typeof metadata?.routineId === 'string' ? metadata.routineId
            : jobs.find(job => job.threadId === thread.id)?.routineId;
          rows.push({
            threadId: thread.id, title: title(bot, thread, kind, metadata?.jobTitle), kind, status: thread.status, archived: thread.archivedAt != null,
            at: thread.updatedAt ?? thread.createdAt ?? 0, hidden: thread.visibility === 'hidden',
            ...(thread.parentThreadId && { parentThreadId: thread.parentThreadId }), ...(kind === 'routine' && routineId && { routineId })
          });
        }
        if (rows.length >= limit) {
          const exhausted = listed.length < HOST_PAGE && start + index + 1 === listed.length;
          return { rows, nextCursor: exhausted ? null : encodeCursor(bot, thread) };
        }
      }
    }
    if (listed.length < HOST_PAGE) return { rows, nextCursor: null };
    const last = listed.at(-1)!;
    if (page + 1 === MAX_HOST_PAGES) return { rows, nextCursor: encodeCursor(bot, last) };
    before = { createdAt: last.createdAt!, id: last.id };
  }
  return { rows, nextCursor: null };
}

/** The visible text of one event, or null for anything a person did not see. */
function visibleEntry(row: PluginSdkThreadEventRow, pluginId: string, showInput: boolean): TranscriptRow | null {
  const data = record(row.payload);
  const payload = record(data.event ?? data);
  if (data.parentToolCallId || payload.parentToolCallId || data.visibility === 'agent-only' || payload.visibility === 'agent-only') return null;
  if (row.type === 'system/thread/interrupted') return { seq: row.seq, role: 'system', text: 'Interrupted. Check the last result before retrying.' };
  let role: TranscriptRow['role'] | undefined;
  let text: unknown;
  if (row.type === 'client/turn/requested') {
    if (!showInput) return null;
    const source = payload.messageSource;
    // Routine, job, bot and thread deliveries are prompts the bot wrote or received, not the user's words.
    if (source !== undefined && record(source).kind !== 'user') return null;
    const input = Array.isArray(payload.input) ? payload.input.map(record) : [];
    role = 'user';
    text = input.flatMap(part => part.type === 'text' && part.visibility !== 'agent-only' && typeof part.text === 'string' ? [part.text] : []).join('\n');
    // Before message-source support these headers were embedded in ordinary input.
    if (!source && typeof text === 'string' && /^\[(?:Bot settings updated by the owner|Routine:|Job from bot |From (?:thread |bot )|Reply from bot )/i.test(text.trimStart())) return null;
  } else if (row.type === 'item/completed') {
    const item = record(payload.item);
    if (item.type !== 'agentMessage' || item.visibility === 'agent-only' || (item.phase && item.phase !== 'final_answer')) return null;
    role = 'assistant';
    text = item.text;
  } else if (row.type === 'system/plugin/message' && payload.pluginId === pluginId) {
    role = 'bot';
    text = payload.text;
  }
  if (!role || typeof text !== 'string') return null;
  const clean = sanitizeVisibleText(text);
  return clean ? { seq: row.seq, role, text: clean } : null;
}

/** A bounded, sanitized page of the visible transcript, newest page first, rows in ascending order. */
export async function monitorThread(threads: Threads, pluginId: string, bot: Bot, jobs: readonly BotJob[],
  args: { threadId: string; beforeSeq?: number; limit?: number }): Promise<{ rows: TranscriptRow[]; nextBeforeSeq: number | null }> {
  const limit = clamp(args.limit, 50, 100);
  const thread = await threads.get({ threadId: args.threadId });
  if (!thread || thread.deletedAt != null || thread.id !== args.threadId) throw new BotValidationError(UNKNOWN_THREAD);
  const [{ kind } = {kind: null}] = await kinds(threads, pluginId, bot, jobs, [thread]);
  if (!kind) throw new BotValidationError(UNKNOWN_THREAD);
  const showInput = thread.visibility !== 'hidden' && kind !== 'job' && kind !== 'routine';
  const rows: TranscriptRow[] = [];
  let beforeSeq = args.beforeSeq;
  for (let batch = 0; batch < MAX_EVENT_BATCHES; batch++) {
    const events = await threads.events.list({ threadId: thread.id, types: VISIBLE_EVENTS, order: 'desc', limit: EVENT_BATCH,
      ...(beforeSeq !== undefined && { beforeSeq }) });
    for (let index = 0; index < events.length; index++) {
      const event = events[index]!;
      const entry = visibleEntry(event, pluginId, showInput);
      if (entry) rows.push(entry);
      if (rows.length >= limit) {
        const exhausted = events.length < EVENT_BATCH && index === events.length - 1;
        return { rows: rows.reverse(), nextBeforeSeq: exhausted ? null : event.seq };
      }
    }
    if (events.length < EVENT_BATCH) return { rows: rows.reverse(), nextBeforeSeq: null };
    beforeSeq = events.at(-1)!.seq;
  }
  return { rows: rows.reverse(), nextBeforeSeq: beforeSeq ?? null };
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[redacted private key]'],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted key]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted key]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[redacted token]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[redacted token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted token]'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key)\w*)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1$2[redacted]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@']
];

/** Strip control characters, redact credential-shaped strings and cap the length of visible text. */
export function sanitizeVisibleText(text: string): string {
  // eslint-disable-next-line no-control-regex
  let clean = text.slice(0, 65536).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, '');
  for (const [pattern, replacement] of SECRET_PATTERNS) clean = clean.replace(pattern, replacement);
  clean = clean.trim();
  return clean.length > MAX_TEXT ? clean.slice(0, MAX_TEXT) + '…' : clean;
}
