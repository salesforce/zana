import type { PluginSdkThreadSummary, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot, RoutineClaim } from './model.js';
import { digest } from './routine-results.js';

type Threads = ZccPluginApi['sdk']['threads'];

const LIST_PAGE = 100;
const MAX_LIST_PAGES = 4;
const METADATA_BATCH = 8;
/** Host and plugin clocks may differ slightly; a run created a little before its claim still counts. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** The durable identity of one scheduled occurrence; it survives routine edits. */
export function occurrenceKey(instanceId: string, routineId: string, dueAt: number): string {
  return digest(JSON.stringify(['routine-occurrence', instanceId, routineId, dueAt]));
}

export type ClaimSearch = { found: PluginSdkThreadSummary } | { found: null; complete: boolean; before?: RoutineClaim['before'] };

/**
 * Only inspect hidden, unparented runs in the time window of the claim.
 * Continue from a durable keyset cursor when a busy host exceeds one tick's
 * read budget. Newer arrivals cannot push an older receipt off the next page.
 */
export async function findClaimedRun(threads: Threads, pluginId: string, bot: Bot, routineId: string, claim: RoutineClaim): Promise<ClaimSearch> {
  let before = claim.before;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const rows = await threads.list({ originPluginId: pluginId, includeHidden: true, limit: LIST_PAGE, order: 'desc', before });
    const candidates = rows.filter(row => row.originPluginId === pluginId && row.visibility === 'hidden' && !row.parentThreadId &&
      row.deletedAt == null && row.projectId === (claim.projectId ?? bot.projectId) &&
      (!claim.hostId || row.hostId === claim.hostId) && (row.createdAt === undefined || row.createdAt >= claim.at - CLOCK_SKEW_MS));
    for (let index = 0; index < candidates.length; index += METADATA_BATCH) {
      const batch = candidates.slice(index, index + METADATA_BATCH);
      const metadata = await Promise.all(batch.map(row => threads.getPluginMetadata({ threadId: row.id })));
      const match = batch.find((_, i) => {
        const meta = metadata[i] as Record<string, unknown>;
        return meta.botRole === 'routine' && meta.botId === bot.id && meta.botInstanceId === bot.instanceId &&
          meta.routineId === routineId && meta.occurrenceKey === claim.key;
      });
      if (match) return { found: match };
    }
    const last = rows.at(-1);
    if (!last || rows.length < LIST_PAGE || (last.createdAt !== undefined && last.createdAt < claim.at - CLOCK_SKEW_MS))
      return { found: null, complete: true };
    if (last.createdAt === undefined || last.id === before?.id) throw new Error('Cannot continue the routine receipt search.');
    before = { createdAt: last.createdAt, id: last.id };
  }
  return { found: null, complete: false, before };
}
