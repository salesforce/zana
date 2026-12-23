import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { recoverTopics } from './topics.js';
import { monitorThread } from './monitor.js';
import { ACTIVE_STATUSES } from './activity.js';
import { type Bot, validatePrompt } from './model.js';
import {
  field,
  invalid,
  keyHash,
  natural,
  object,
  provisionReplica,
  queueNotice,
  replicaId,
  snapshot,
  type History
} from './owner-state.js';
import type { BotService } from './service.js';

const uuid = (value: unknown) => {
  const id = field(value);
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) invalid();
  return id;
};
const stale = () => invalid('This link no longer owns the remote bot.');

/** Only the private owner's staged plugin registers this RPC. Untrusted callers cannot choose another Project or bot. */
export class OwnerCommands {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(
    private readonly zcc: Pick<ZccPluginApi, 'sdk' | 'pluginId'>,
    private readonly service: BotService,
    private readonly history: History,
    private readonly authority: string
  ) {}

  async receive(input: unknown): Promise<unknown> {
    const raw = object(input);
    if (!this.authority || raw.authority !== this.authority) return stale();
    const ownerId = uuid(raw.ownerId);
    const instance = uuid(raw.botInstanceId);
    const projectId = field(raw.projectId);
    const linkHash = keyHash(field(raw.linkId));
    const generation = field(raw.generation);
    if (!/^[1-9]\d{0,18}$/.test(generation)) invalid();
    const id = replicaId(projectId, instance);
    const payload = object(raw.payload ?? {});
    const run = async () => {
      const project = (await this.zcc.sdk.projects.list()).find((row) => row.id === projectId && row.local);
      const machine = project?.executionMachines?.find((m) => m.isDefault && m.connected);
      if (!machine) return invalid('The service checkout is not ready.');
      const check = (bot: Bot | undefined, exact = true) => {
        const replica = bot?.resident;
        if (
          !bot ||
          bot.instanceId !== instance ||
          bot.projectId !== projectId ||
          bot.hostId !== machine.id ||
          !replica ||
          replica.ownerId !== ownerId ||
          replica.linkHash !== linkHash ||
          (exact && replica.generation !== generation)
        )
          return stale();
        return bot;
      };
      const { store } = this.service;
      const current = await store.get(id);
      if (raw.action === 'enable' || raw.action === 'configure') {
        const configure = raw.action === 'configure';
        if (current || configure) check(current, configure);
        return this.service.withScheduleLock(
          id,
          async () => {
            // A scheduler may have recorded a claim or a direct delivery while
            // this command waited. Inspect the state under the same lock as spawn.
            const fresh = await store.get(id);
            if (fresh || configure) check(fresh, configure);
            if (fresh && (fresh.resident?.generation !== generation || fresh.resident.revision !== payload.revision)) {
              await this.service.assertTransferIdle(fresh);
            }
            const saved = await store.writeReplica(id, (prior) => {
              if (prior || configure) check(prior, configure);
              if (
                prior?.resident?.generation === generation &&
                !configure &&
                prior.resident.revision !== payload.revision
              )
                return stale();
              return provisionReplica(
                payload,
                prior,
                { ownerId, linkHash, generation },
                { botInstanceId: instance, projectId, hostId: machine.id },
                Date.now()
              );
            });
            return snapshot(saved, 0);
          },
          true
        );
      }
      // A request to cancel an uncertain activation may arrive before the original
      // enable. Persist a tombstone so that late delivery cannot start a second timer.
      if (raw.action === 'disable' && (!current || BigInt(current.resident?.generation ?? 0) < BigInt(generation))) {
        if (current) check(current, false);
        return this.service.withScheduleLock(
          id,
          async () => {
            const cancelled = await store.writeReplica(id, (prior) => {
              if (prior) check(prior, false);
              const row = provisionReplica(
                { name: 'Cancelled transfer', routines: [], revision: 1 },
                prior,
                { ownerId, linkHash, generation },
                { botInstanceId: instance, projectId, hostId: machine.id },
                Date.now()
              );
              row.resident!.active = false;
              return row;
            });
            return snapshot(cancelled, 0);
          },
          true
        );
      }
      const bot = check(current);
      if (raw.action === 'disable') {
        return this.service.withScheduleLock(
          id,
          async () => {
            await this.collectTasks(bot);
            const fresh = check(await store.get(id));
            if (fresh.resident!.active) await this.service.assertTransferIdle(fresh);
            const stopped = await store.changeInstance(fresh, (row) => {
              check(row).resident!.active = false;
            });
            return snapshot(stopped, natural(payload.after ?? 0));
          },
          true
        );
      }
      if (!bot.resident!.active) return stale();
      switch (raw.action) {
        case 'sync': {
          await this.collectTasks(bot);
          return snapshot(check(await store.get(id)), natural(payload.after ?? 0));
        }
        case 'threads':
          return this.history.threads(bot, payload);
        case 'thread':
          return this.history.thread(bot, payload);
        case 'task': {
          const requestId = uuid(payload.requestId);
          const message = validatePrompt(payload.message, 'task');
          if (message.length > 4000) invalid('Shorten this task to 4,000 characters.');
          // Native topic reservations handle lost acknowledgements and reject a changed prompt under the same key.
          return this.service.openConversationPost(id, requestId, message);
        }
        case 'run': {
          const requestId = field(payload.requestId);
          if (!/^[1-9]\d{0,15}$/.test(requestId)) return invalid();
          const sequence = natural(Number(requestId));
          const routineId = field(payload.routineId);
          const prior = bot.resident!.manual.find((row) => row.requestId === requestId);
          if (prior) {
            if (prior.routineId !== routineId || !prior.threadId)
              return invalid('Review this run before starting another.');
            return { threadId: prior.threadId };
          }
          // Older receipts may leave the bounded history. Their request numbers
          // are still consumed and must never authorize another launch.
          if (sequence <= (bot.resident!.manualSequence ?? 0)) return invalid('Review this run before starting another.');
          if (!bot.routines.some((r) => r.id === routineId)) return invalid();
          await store.changeInstance(bot, (row) => {
            row.resident!.manualSequence = sequence;
            const manual = row.resident!.manual;
            manual.push({ requestId, routineId });
            if (manual.length > 100) manual.shift();
          });
          const result = await this.service.runRoutine(id, routineId);
          await store.changeInstance(bot, (row) => {
            row.resident!.manual.find((m) => m.requestId === requestId)!.threadId = result.threadId;
          });
          return result;
        }
        default:
          return invalid();
      }
    };
    // Serialize control commands, including idempotent request reservations. The
    // scheduler itself shares the service's routine lock with all ownership edits.
    const action = (this.pending.get(id) ?? Promise.resolve()).then(run, run);
    this.pending.set(id, action);
    try {
      return await action;
    } finally {
      if (this.pending.get(id) === action) this.pending.delete(id);
    }
  }

  private async collectTasks(bot: Bot) {
    // This method is invoked with the owner command queue held. During disable
    // the bot lock is already held too, so do not call service.topics recursively.
    if (bot.resident!.tasks.some((task) => !task.threadId))
      bot = await recoverTopics(this.zcc.sdk, this.zcc.pluginId, this.service.store, bot);
    const tasks = bot.resident!.tasks.filter((t) => !t.delivered);
    for (const task of tasks) {
      if (!task.threadId || !bot.topics?.some((row) => row.requestId === task.requestId && row.threadId === task.threadId)) continue;
      const thread = await this.zcc.sdk.threads.get({ threadId: task.threadId });
      if (
        !thread ||
        thread.originPluginId !== this.zcc.pluginId ||
        thread.projectId !== bot.projectId ||
        thread.hostId !== bot.hostId ||
        ACTIVE_STATUSES.has(thread.status)
      )
        continue;
      const result =
        thread.status === 'idle'
          ? (await monitorThread(this.zcc.sdk.threads, this.zcc.pluginId, bot, this.service.store.jobsSnapshot(), {
              threadId: thread.id
            })).rows.findLast((row) => row.role === 'assistant')?.text
          : undefined;
      await this.service.store.changeInstance(bot, (current) => {
        const receipt = current.resident!.tasks.find((t) => t.requestId === task.requestId);
        if (!receipt || receipt.delivered) return;
        queueNotice(
          current,
          result ? '**Remote task**\n' + result : 'Remote task ended without a confirmed answer. Review it in Monitor.'
        );
        receipt.delivered = true;
      });
    }
  }
}
