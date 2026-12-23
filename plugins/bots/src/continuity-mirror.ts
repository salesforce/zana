import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot, RoutineRun } from './model.js';
import {
  authorizedConversation,
  hash,
  invalid,
  payloadOf,
  resultOf,
  unpack,
  pack,
  type Authority,
  type Checkpoint,
  type Entry
} from './continuity-state.js';
import { sharedNotes } from './continuity-memory.js';
import type { BotService } from './service.js';
import type { Send } from './continuity-worker.js';

const escapeMarkdown = (label: string) => label.replace(/[\\`*_\[\]<>~!]/g, '\\$&');

export function assertBound(bot: Bot, state: Authority) {
  if (
    !bot.instanceId ||
    !bot.isPrimaryAssistant ||
    !bot.continuity ||
    bot.continuity.assistantId !== state.assistantId ||
    bot.continuity.deviceId !== state.deviceId ||
    (state.snapshot && unpack(state).source !== bot.instanceId)
  )
    return invalid('This installation is linked to a different assistant. Check the original device.');
}

function mergeSchedule(bot: Bot, item: Entry) {
  const { routineId, runAt } = payloadOf(item);
  const schedule = routineId && bot.routines.find((row) => row.id === routineId);
  if (!schedule || !runAt) return;
  const result = resultOf(item);
  if ((schedule.lastRunAt ?? 0) < runAt) {
    schedule.lastRunAt = runAt;
    if (schedule.runAt !== undefined && schedule.runAt <= runAt) schedule.enabled = false;
    if ((schedule.waitingForMachineAt ?? 0) <= runAt) delete schedule.waitingForMachineAt;
    if (result && !result.quiet) schedule.lastResult = result.text.slice(0, 2000);
    const run: RoutineRun = {
      at: runAt,
      status: !result ? 'failed' : result.quiet ? 'quiet' : 'posted',
      ...(!result && { error: 'Cancelled after review.' })
    };
    schedule.runs = [run, ...(schedule.runs ?? [])].slice(0, 5);
  }
}

/** The laptop mirrors authoritative results even as a standby. This step has
 * no model or external effects. The durable Home key survives both a crash
 * between post and KV commit and a change in the executing machine. */
export class ContinuityMirror {
  /** A restored local copy can predate items already archived at the coordinator.
   * Commit all consumed instants before releasing the independent startup barrier. */
  async restoreWatermarks(bot: Bot, state: Authority) {
    assertBound(bot, state);
    const profile = unpack(state);
    await this.service.store.changeInstance(bot, current => {
      if (current.continuity?.phase !== 'retiring' || current.continuity.assistantId !== state.assistantId)
        return invalid();
      for (const item of state.items.slice().reverse()) {
        if (item.status === 'completed' || item.status === 'cancelled') mergeSchedule(current, item);
      }
      for (const saved of profile.schedules) {
        const local = current.routines.find(r => r.id === saved.id);
        if (!local || !saved.lastRunAt || saved.lastRunAt < (local.lastRunAt ?? 0)) continue;
        local.lastRunAt = saved.lastRunAt;
        if ((local.waitingForMachineAt ?? 0) <= saved.lastRunAt) delete local.waitingForMachineAt;
        if (local.runAt !== undefined && local.runAt <= saved.lastRunAt) local.enabled = false;
      }
    });
  }

  private nextMemory = 0;
  constructor(
    private readonly zcc: ZccPluginApi,
    private readonly service: BotService,
    private readonly send: Send
  ) {}
  async sync(bot: Bot, state: Authority) {
    assertBound(bot, state);
    const profile = unpack(state);
    const key = 'continuity:delivered:' + state.assistantId;
    const missedKey = 'continuity:undelivered:' + state.assistantId;
    const missed = new Set((await this.zcc.storage.kv.get<string[]>(missedKey)) ?? []);
    const delivered = new Set((await this.zcc.storage.kv.get<string[]>(key)) ?? []);
    const settled = state.items.filter((row) => ['completed', 'cancelled'].includes(row.status)).reverse();
    const fresh = settled.filter((row) => !delivered.has(row.id));
    // A bounded batch prevents a backfill from holding the scheduler lock.
    // A release back to the legacy timer must persist every terminal
    // occurrence before the scheduling barrier can be removed.
    for (const item of state.paused || state.retired ? fresh : fresh.slice(0, 16)) {
      if ((await this.post(bot, profile, item)) === false) {
        missed.add(item.id);
        await this.zcc.storage.kv.set(missedKey, [...missed].slice(-256));
      }
      if (payloadOf(item).routineId)
        await this.service.store.changeInstance(bot, (current) => {
          if (current.continuity?.assistantId !== state.assistantId) return invalid();
          mergeSchedule(current, item);
        });
      delivered.add(item.id);
      await this.zcc.storage.kv.set(key, [...delivered].slice(-256));
      this.service.changed(bot.id);
    }
    if (state.retired || state.paused) return state;
    let edit = false;
    // Preserve the consumed instant beyond the hot ledger's retention horizon.
    for (const item of settled) {
      if (!delivered.has(item.id)) continue;
      const { routineId, runAt } = payloadOf(item);
      const schedule = profile.schedules.find((r) => r.id === routineId);
      if (schedule && runAt && runAt > (schedule.lastRunAt ?? 0)) {
        schedule.lastRunAt = runAt;
        delete schedule.waitingForMachineAt;
        edit = true;
      }
    }
    if (state.now >= this.nextMemory) {
      // Any missing or newly archived topic loses both its exported context
      // and all dependent schedules. It is never redirected to Home.
      const revoked = new Set<string>();
      const topics = profile.conversations.slice(1);
      for (let i = 0; i < topics.length; i += 6) {
        await Promise.all(
          topics.slice(i, i + 6).map(async (t) => {
            if (!(await authorizedConversation(this.zcc, bot, profile, t.id))) revoked.add(t.id);
          })
        );
      }
      if (revoked.size) {
        profile.conversations = profile.conversations.filter((t) => !revoked.has(t.id));
        profile.schedules = profile.schedules.filter((r) => {
          if (!r.topicThreadId || !revoked.has(r.topicThreadId)) return true;
          profile.blocked.push(r.name + ' · Original topic removed or unavailable.');
          return false;
        });
        edit = true;
      }
      const notes = await sharedNotes(this.zcc, bot);
      if (JSON.stringify(notes) !== JSON.stringify(profile.notes)) {
        profile.notes = notes;
        edit = true;
      }
    }
    if (edit)
      state = await this.send({
        op: 'profile',
        epoch: state.epoch,
        revision: state.revision,
        snapshot: pack(profile)
      });
    if (state.now >= this.nextMemory) this.nextMemory = state.now + 30000;
    if (fresh.length || settled.length > 64 || Buffer.byteLength(JSON.stringify(state.items)) >= 1024 * 1024) {
      const ids = settled
        .filter((i) => delivered.has(i.id))
        .slice(0, 64)
        .map((i) => i.id);
      if (ids.length) state = await this.send({ op: 'ack', epoch: state.epoch, ids });
    }
    return state;
  }

  private async post(bot: Bot, profile: Checkpoint, item: Entry) {
    const result = resultOf(item);
    if (!result || result.quiet) return;
    const { topicId, message, routineId, title } = payloadOf(item);
    const threadId = topicId ?? profile.homeId;
    if (!(await authorizedConversation(this.zcc, bot, profile, threadId))) return false;
    const threads = this.zcc.sdk.threads;
    if (!threads.postMessageOnce) return invalid();
    const label = routineId || item.kind === 'reminder' || item.kind === 'event' ? title : message.slice(0, 300);
    const text = item.kind === 'event' ? escapeMarkdown(result.text) : result.text;
    await threads.postMessageOnce({
      threadId,
      requestId: hash('mirror', profile.assistantId, item.id, threadId),
      text: ('**' + escapeMarkdown(label) + '**\n\n' + text).slice(0, 8000)
    });
  }
}
