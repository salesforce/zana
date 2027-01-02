import { randomBytes } from 'node:crypto';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { ContractJson } from '@zana-ai/zcc-domain';
import { BotValidationError, type Bot, type BotRoutine, type RoutineRun } from './model.js';
import { projectMachine } from './execution-target.js';
import type { BotService } from './service.js';
import {
  configuration,
  field,
  invalid,
  keyHash,
  natural,
  object,
  type History,
  type Link,
  type Startup
} from './owner-state.js';
import type { OwnerRequest } from './owner-request.js';
import { scheduledTopicOptions } from './topics.js';
import { sanitizeVisibleText } from './monitor.js';
import { checkedPage } from './owner-monitor.js';

type Host = Pick<ZccPluginApi, 'host' | 'sdk' | 'storage' | 'pluginId'>;
type Health = {
  binding?: string;
  undelivered?: number;
  pendingManual?: string[];
  providerIds?: string[];
  pendingTask?: { requestId: string; message: string };
  eligible: boolean;
  status: 'local' | 'unavailable' | 'uninstalled' | 'ready' | 'stopped' | 'changed' | 'offline';
  ownerId?: string;
  startup?: Startup;
  reason?: string;
  lastSyncAt?: number;
  phase?: Link['phase'];
  needsSync?: boolean;
};
type Credential = {
  generation: number;
  linkId: string;
  // Only one uncertain assignment per owner. Retain the original privately so
  // a panel remount, restart or changed schedule cannot turn a retry into new work.
  pendingTask?: { requestId: string; message: string; ownerId: string };
};
type Page = { key: string; data: Record<string, unknown>; syncedAt: number };
const closed = () =>
  invalid('The remote service did not confirm the request. Reconnect and check Monitor before retrying.');
const active = (bot: Bot) => {
  if (bot.autonomy?.phase !== 'active') invalid('Finish connecting the bot service first.');
  return bot.autonomy!;
};
const keyFor = (bot: Bot) => 'owner-key:' + field(bot.instanceId);
const cacheKey = (bot: Bot) => 'owner-pages:' + field(bot.instanceId);

function scheduleUpdate(raw: unknown, routine: BotRoutine) {
  const update = object(raw);
  const at = update.lastRunAt === undefined ? undefined : natural(update.lastRunAt);
  if (typeof update.enabled !== 'boolean') invalid();
  if ((at ?? 0) >= (routine.lastRunAt ?? 0)) {
    if (update.waitingForMachineAt !== undefined && update.enabled)
      routine.waitingForMachineAt = natural(update.waitingForMachineAt);
    else delete routine.waitingForMachineAt;
  }
  if (at !== undefined && at >= (routine.lastRunAt ?? 0)) {
    routine.lastRunAt = at;
    if (routine.runAt !== undefined && at >= routine.runAt) routine.enabled = false;
    if (typeof update.lastResult === 'string') routine.lastResult = update.lastResult.slice(0, 2000);
    if (typeof update.lastDigest === 'string') routine.lastDigest = update.lastDigest.slice(0, 128);
    if (update.lastPrices && routine.currencies) {
      const prices = object(update.lastPrices);
      routine.lastPrices = Object.fromEntries(
        routine.currencies.filter((c) => Number.isFinite(prices[c])).map((c) => [c, Number(prices[c])])
      );
    }
    if (Array.isArray(update.runs)) {
      const received: RoutineRun[] = update.runs.slice(0, 5).map((rawRun) => {
        const run = object(rawRun);
        if (!['posted', 'quiet', 'running', 'sent', 'failed', 'unconfirmed'].includes(String(run.status))) invalid();
        return {
          at: natural(run.at),
          status: run.status as RoutineRun['status'],
          ...(typeof run.error === 'string' && { error: run.error.slice(0, 200) })
        };
      });
      const previous = routine.runs?.filter((old) => !received.some((row) => row.at === old.at)) ?? [];
      routine.runs = [...received, ...previous].slice(0, 5);
    }
  }
}

export class Autonomy {
  private readonly cacheWrites = new Map<string, Promise<void>>();
  constructor(
    private readonly zcc: Host,
    private readonly service: BotService,
    private readonly history: History
  ) {}

  private async writeCache(key: string, work: () => Promise<void>) {
    const task = (this.cacheWrites.get(key) ?? Promise.resolve()).then(work, work);
    this.cacheWrites.set(key, task);
    try {
      await task;
    } finally {
      if (this.cacheWrites.get(key) === task) this.cacheWrites.delete(key);
    }
  }

  private async target(bot: Bot) {
    const project = (await this.zcc.sdk.projects.list()).find((p) => p.id === bot.projectId);
    const machine = projectMachine(project, bot.hostId);
    const link = bot.autonomy;
    const mismatch = !!link && (link.hostId !== machine?.id || link.hostId !== bot.hostId);
    return {
      machine,
      mismatch,
      local: !!project?.local && !!machine?.isDefault,
      eligible:
        !!machine &&
        !mismatch &&
        !bot.isHelper &&
        !bot.isPrimaryAssistant &&
        !bot.resident &&
        (project?.local === false || (project?.local === true && !machine.isDefault))
    };
  }

  private async call(bot: Bot, input: OwnerRequest): Promise<unknown> {
    const { eligible, machine } = await this.target(bot);
    if (!eligible || !machine?.connected) return invalid('Reconnect the registered machine to reach this bot service.');
    try {
      const response = await this.zcc.host.projectCall({
        projectId: bot.projectId,
        hostId: machine.id,
        method: 'owner',
        ...(input.action === 'relaunch' && { timeoutMs: 90_000 }),
        input: input as unknown as ContractJson
      });
      return response.result;
    } catch {
      return closed();
    }
  }

  async status(bot: Bot): Promise<Health> {
    const link = bot.autonomy;
    const fields = link
      ? {
          phase: link.phase,
          needsSync: link.needsSync,
          lastSyncAt: link.lastSyncAt,
          ownerId: link.ownerId,
          startup: link.startup,
          undelivered: link.undelivered
        }
      : {};
    const { eligible, machine, mismatch, local } = await this.target(bot);
    if (mismatch) return { ...fields, eligible: false, status: 'changed' };
    if (!eligible)
      return {
        ...fields,
        eligible: false,
        status: local ? 'local' : 'unavailable',
        reason:
          bot.isHelper || bot.isPrimaryAssistant ? 'Choose a personal bot to use autonomous scheduling.' : undefined
      };
    if (!link && bot.routines.some(routine => routine.kind === 'program')) {
      return { ...fields, eligible: false, status: 'unavailable', reason: 'Remove Code Mode routines before transferring desktop scheduling.' };
    }
    if (!machine?.connected) return { ...fields, eligible, status: 'offline' };
    try {
      const answer = object(await this.call(bot, { action: 'status' }));
      if (link && answer.ownerId !== link.ownerId) return { ...fields, eligible: false, status: 'changed' };
      if (answer.status === 'uninstalled') return { ...fields, eligible, status: 'uninstalled' };
      if (
        (answer.status !== 'ready' && answer.status !== 'stopped') ||
        (answer.startup !== 'systemd' && answer.startup !== 'launchd' && answer.startup !== 'manual')
      )
        return closed();
      const ownerId = field(answer.ownerId);
      const credential = link && (await this.zcc.storage.kv.get<Credential>(keyFor(bot)));
      const pending = credential?.pendingTask;
      if (pending && (pending.ownerId !== ownerId || String(credential.generation) !== link?.generation)) return closed();
      const pendingTask = pending && { requestId: pending.requestId, message: sanitizeVisibleText(pending.message) };
      const pendingManual = Object.keys(link?.pendingRuns ?? {}).map(
        (id) => bot.routines.find((r) => r.id === id)?.name ?? id
      );
      const binding = keyHash(
        JSON.stringify([
          bot.id,
          bot.instanceId ?? bot.createdAt,
          bot.projectId,
          machine.id,
          ownerId,
          link?.generation,
          link?.phase,
          link?.revision,
          link?.pendingRuns,
          pending && [pending.requestId, keyHash(pending.message)],
          bot.providerId,
          bot.model,
          bot.name,
          bot.personality,
          bot.routines.map((r) => [r.id, r.enabled, r.prompt, r.kind, r.runAt, r.cron, r.timezone, r.topicExecution])
        ])
      );
      const providerIds = Array.isArray(answer.providerIds)
        ? answer.providerIds.slice(0, 64).map(id => field(id))
        : [];
      const missingProvider =
        !link &&
        answer.status === 'ready' &&
        [bot.providerId, ...bot.routines.map((r) => r.topicExecution?.providerId)].some(
          (id) => id && !providerIds.includes(id)
        );
      if (missingProvider)
        return {
          ...fields,
          eligible: false,
          status: 'unavailable',
          reason: 'Install the selected bot and topic providers on the remote service before enabling it.'
        };
      return { ...fields, eligible, status: answer.status, ownerId, startup: answer.startup, binding, pendingManual, pendingTask, providerIds };
    } catch {
      return {
        ...fields,
        eligible,
        status: 'unavailable',
        reason: 'Check the remote service installation and its authorized Project folder.'
      };
    }
  }

  private async request(bot: Bot, action: OwnerRequest['action'], payload: unknown = {}) {
    const link = bot.autonomy;
    const credential = await this.zcc.storage.kv.get<Credential>(keyFor(bot));
    if (!link || !credential || String(credential.generation) !== link.generation) return closed();
    return this.call(bot, {
      action,
      botInstanceId: bot.instanceId,
      linkId: credential.linkId,
      generation: link.generation,
      ownerId: link.ownerId,
      payload
    });
  }

  private async checkedConfiguration(bot: Bot, hostId: string) {
    const settings = configuration(bot);
    const home = await this.zcc.sdk.threads.get({ threadId: bot.autonomy?.homeId ?? bot.mainThreadId! });
    if (
      !home ||
      home.deletedAt != null ||
      !home.environmentId ||
      home.hostId !== hostId ||
      home.projectId !== bot.projectId ||
      home.originPluginId !== this.zcc.pluginId
    )
      return closed();
    const checkout = async (environmentId: string) => {
      const env = await this.zcc.sdk.environments.get({ environmentId });
      if (env.id !== environmentId || env.projectId !== bot.projectId || env.hostId !== hostId || !env.path) {
        return invalid('The original checkout is unavailable.');
      }
      return env.path;
    };
    const root = await checkout(home.environmentId);
    for (const routine of bot.routines) {
      if (!routine.topicThreadId) continue;
      const origin = await this.zcc.sdk.threads.get({ threadId: routine.topicThreadId });
      if (
        !origin ||
        origin.deletedAt != null ||
        origin.archivedAt != null ||
        origin.projectId !== bot.projectId ||
        origin.hostId !== hostId ||
        origin.originPluginId !== this.zcc.pluginId ||
        !bot.topics?.some((t) => t.threadId === origin.id)
      ) {
        invalid(
          'A routine belongs to an unavailable topic or another checkout. Review its schedule before connecting.'
        );
      }
      if (!routine.kind || routine.kind === 'agent') {
        await scheduledTopicOptions(this.zcc.sdk, origin, routine.topicExecution);
        if (!origin.environmentId || (await checkout(origin.environmentId)) !== root) {
          invalid('A topic uses another checkout. Keep its schedule on the original machine.');
        }
      }
    }
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      ...settings,
      providerId: settings.providerId ?? home.providerId,
      checkout: root,
      routines: settings.routines.map((r) => ({
        ...r,
        ...(!r.runAt && !r.timezone && { timezone }),
        ...(r.execution && { execution: { ...r.execution, checkout: root } })
      }))
    };
  }

  private async bind(bot: Bot, health: Health, hostId: string) {
    if (!bot.mainThreadId || !health.ownerId || !health.startup || !this.zcc.sdk.threads.postMessageOnce)
      return closed();
    await this.service.assertTransferIdle(bot);
    const resolved = await this.checkedConfiguration(bot, hostId);
    const required = [resolved.providerId, ...resolved.routines.map(row => row.execution?.providerId)];
    if (!resolved.providerId || required.some(id => id && !health.providerIds?.includes(id))) {
      return invalid('Install the selected Home and topic providers on the remote service before enabling it.');
    }
    const previous = await this.zcc.storage.kv.get<Credential>(keyFor(bot));
    const generation = (previous?.generation ?? 0) + 1;
    const linkId = previous?.linkId ?? randomBytes(32).toString('hex');
    await this.zcc.storage.kv.set(keyFor(bot), { generation, linkId });
    const link: Link = {
      phase: 'enabling',
      hostId,
      ownerId: health.ownerId,
      homeId: bot.mainThreadId,
      cursor: 0,
      generation: String(generation),
      revision: 1,
      startup: health.startup
    };
    // Persist the scheduling barrier before the first message can reach a second scheduler.
    return this.service.store.changeInstance(bot, (row) => {
      row.hostId = hostId;
      row.autonomy = link;
    });
  }

  async control(ref: string, action: unknown, expected?: string): Promise<Health> {
    if (typeof action !== 'string' || !['enable', 'disable', 'relaunch', 'sync', 'review', 'clearTask'].includes(action)) invalid();
    const target = await this.service.requireBot(ref);
    if (action === 'enable' && !target.autonomy) {
      const health = await this.status(target);
      if (expected !== undefined && health.binding !== expected) return closed();
      if (health.status !== 'ready') invalid('Connect a ready, authorized remote service first.');
      await this.service.openMainThread(target.id);
    }
    return this.service.withScheduleLock(
      target.id,
      async () => {
        let bot = await this.service.requireBot(target.id);
        if (bot.createdAt !== target.createdAt || bot.instanceId !== target.instanceId) return closed();
        const health = await this.status(bot);
        if (expected !== undefined && health.binding !== expected) return closed();
        if (action === 'relaunch') {
          if (health.status === 'stopped' && health.ownerId) await this.call(bot, { action, ownerId: health.ownerId });
          else if (health.status !== 'ready') return invalid('Reconnect the machine and check the installation first.');
          return this.status(bot);
        }
        if (health.status !== 'ready') return invalid('The bot service must be connected to confirm this change.');
        if (action === 'clearTask') {
          if (!expected || !health.pendingTask) return closed();
          const credential = await this.zcc.storage.kv.get<Credential>(keyFor(bot));
          if (!credential || credential.pendingTask?.requestId !== health.pendingTask.requestId) return closed();
          await this.zcc.storage.kv.set(keyFor(bot), { linkId: credential.linkId, generation: credential.generation });
          this.service.changed(bot.id);
          return this.status(bot);
        }
        if (action === 'review') {
          if (!expected || !health.pendingManual?.length) return closed();
          const updated = await this.service.store.changeInstance(bot, (row) => {
            delete active(row).pendingRuns;
          });
          this.service.changed(bot.id);
          return this.status(updated);
        }
        if (action === 'enable' && !bot.autonomy) {
          const { machine, eligible } = await this.target(bot);
          if (!machine || !eligible) return closed();
          if (!bot.instanceId) bot = await this.service.store.ensureInstance(bot);
          bot = await this.bind(bot, health, machine.id);
          this.service.changed(bot.id);
        }
        if (action === 'disable' && bot.autonomy) {
          if (health.pendingTask || health.pendingManual?.length)
            return invalid('Review unconfirmed work in Monitor before disabling autonomous scheduling.');
          bot = await this.service.store.changeInstance(bot, (row) => {
            row.autonomy!.phase = 'disabling';
          });
          this.service.changed(bot.id);
        }
        if (bot.autonomy) bot = await this.syncLocked(bot);
        return this.status(bot);
      },
      true
    );
  }

  /** Call only while holding the routine queue. A failed response leaves scheduling on its prior side of the barrier. */
  async syncLocked(bot: Bot): Promise<Bot> {
    const link = bot.autonomy;
    if (!link) return bot;
    const cmd =
      link.phase === 'disabling'
        ? 'disable'
        : link.phase === 'enabling'
          ? 'enable'
          : link.needsSync
            ? 'configure'
            : 'sync';
    const answer = object(
      await this.request(
        bot,
        cmd,
        cmd === 'enable' || cmd === 'configure'
          ? await this.checkedConfiguration(bot, link.hostId)
          : { after: link.cursor }
      )
    );
    if (
      answer.ownerId !== link.ownerId ||
      answer.botInstanceId !== bot.instanceId ||
      answer.generation !== link.generation ||
      answer.active !== (cmd !== 'disable') ||
      (answer.revision !== link.revision && cmd !== 'disable') ||
      !Array.isArray(answer.notices) ||
      !Array.isArray(answer.schedules) ||
      answer.notices.length > 100 ||
      answer.schedules.length > 20 ||
      natural(answer.sequence) < link.cursor
    )
      return closed();
    const missed = await this.deliver(bot, link, answer.notices, Number(answer.sequence));
    const updated = await this.service.store.changeInstance(bot, (current) => {
      if (current.autonomy?.generation !== link.generation || current.autonomy.revision !== link.revision)
        return closed();
      for (const raw of answer.schedules as unknown[]) {
        const update = object(raw);
        const routine = current.routines.find((r) => r.id === update.id);
        if (routine) scheduleUpdate(update, routine);
      }
      if (cmd === 'disable') delete current.autonomy;
      else
        current.autonomy = {
          ...link,
          cursor: Number(answer.sequence),
          lastSyncAt: Date.now(),
          phase: 'active',
          needsSync: false,
          undelivered: (link.undelivered ?? 0) + missed
        };
    });
    this.service.changed(bot.id);
    return updated;
  }

  private async deliver(bot: Bot, link: Link, notices: unknown[], sequence: number) {
    const post = this.zcc.sdk.threads.postMessageOnce;
    if (!post) return closed();
    let seen = link.cursor;
    let missed = 0;
    const send = async (threadId: string, seq: number, text: string) => {
      const thread = await this.zcc.sdk.threads.get({ threadId });
      if (!thread || thread.deletedAt != null || thread.archivedAt != null) {
        missed++;
        return;
      }
      if (
        thread.originPluginId !== this.zcc.pluginId ||
        thread.projectId !== bot.projectId ||
        thread.hostId !== link.hostId
      )
        return closed();
      const requestId = keyHash(JSON.stringify([link.ownerId, bot.instanceId, link.generation, seq]));
      await post({ threadId, text, requestId });
    };
    for (const raw of notices) {
      const notice = object(raw);
      const seq = natural(notice.seq);
      if (seq <= seen) continue;
      if (seq > sequence || typeof notice.text !== 'string' || !notice.text.trim() || notice.text.length > 8000)
        return closed();
      if (seq > seen + 1)
        await send(
          link.homeId,
          1 - seq,
          'Some earlier results have left the sync queue. Check the remote thread history in Monitor.'
        );
      const topicId = notice.topicId === undefined ? undefined : field(notice.topicId);
      if (topicId && !bot.topics?.some((t) => t.threadId === topicId)) missed++;
      else await send(topicId ?? link.homeId, seq, notice.text);
      seen = seq;
    }
    if (seen !== sequence) return closed();
    return missed;
  }

  async runLocked(bot: Bot, routine: BotRoutine) {
    const current = bot.autonomy?.needsSync ? await this.syncLocked(bot) : bot;
    const link = active(current);
    const previous =
      link.pendingRuns && Object.hasOwn(link.pendingRuns, routine.id) ? link.pendingRuns[routine.id] : undefined;
    const requestId = previous ?? String(natural((link.manualSequence ?? 0) + 1));
    if (!previous)
      await this.service.store.changeInstance(current, (row) => {
        row.autonomy!.manualSequence = Number(requestId);
        row.autonomy!.pendingRuns = { ...row.autonomy!.pendingRuns, [routine.id]: requestId };
      });
    const result = object(await this.request(current, 'run', { routineId: routine.id, requestId }));
    field(result.threadId);
    await this.service.store.changeInstance(current, (row) => {
      delete row.autonomy!.pendingRuns![routine.id];
    });
    // Never send a foreign thread identity to a desktop navigation action.
    return { threadId: routine.topicThreadId ?? link.homeId };
  }

  async task(ref: string, requestId: unknown, message: unknown, expected?: string) {
    const target = await this.service.requireBot(ref);
    return this.service.withScheduleLock(target.id, async () => {
      const bot = await this.service.requireBot(target.id);
      active(bot);
      if (expected !== undefined && (await this.status(bot)).binding !== expected) return closed();
      if (
        bot.instanceId !== target.instanceId ||
        typeof message !== 'string' ||
        !message.trim() ||
        message.length > 4000
      )
        invalid();
      const id = field(requestId);
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return invalid();
      const link = active(bot);
      const credential = await this.zcc.storage.kv.get<Credential>(keyFor(bot));
      if (!credential || String(credential.generation) !== link.generation) return closed();
      const pending = credential.pendingTask;
      if (pending && (pending.ownerId !== link.ownerId || pending.requestId !== id ||
          (pending.message !== message && sanitizeVisibleText(pending.message) !== message))) return closed();
      if (!pending) {
        await this.zcc.storage.kv.set(keyFor(bot), {
          ...credential, pendingTask: { requestId: id, message, ownerId: link.ownerId }
        });
      }
      try {
        const result = object(await this.request(bot, 'task', { requestId: id, message: pending?.message ?? message }));
        const threadId = field(result.threadId);
        await this.zcc.storage.kv.set(keyFor(bot), { generation: credential.generation, linkId: credential.linkId });
        return { threadId };
      } finally {
        this.service.changed(bot.id);
      }
    });
  }

  async read(ref: string, kind: 'threads' | 'thread', input: Record<string, unknown>) {
    const bot = await this.service.requireBot(ref);
    if (!input.source || input.source === 'desktop') return this.history[kind](bot, input);
    if (input.source !== 'owner' || !bot.autonomy) return invalid();
    const args =
      kind === 'threads'
        ? { cursor: input.cursor, limit: input.limit }
        : { threadId: field(input.threadId), beforeSeq: input.beforeSeq, limit: input.limit };
    const key = keyHash(JSON.stringify([bot.autonomy.ownerId, bot.autonomy.generation, kind, args]));
    const cache = cacheKey(bot);
    let page: Record<string, unknown>;
    try {
      page = checkedPage(kind, await this.request(bot, kind, args));
    } catch (error) {
      const cached = (await this.zcc.storage.kv.get<Page[]>(cache))?.find((p) => p.key === key);
      if (cached) return { ...cached.data, cached: true, syncedAt: cached.syncedAt };
      throw error;
    }
    const syncedAt = Date.now();
    await this.writeCache(cache, async () => {
      const current = await this.service.store.get(bot.id);
      if (current?.instanceId !== bot.instanceId || current?.autonomy?.generation !== bot.autonomy?.generation)
        return closed();
      const pages = [
        { key, data: page, syncedAt },
        ...((await this.zcc.storage.kv.get<Page[]>(cache)) ?? []).filter((p) => p.key !== key)
      ].slice(0, 20);
      while (pages.length && Buffer.byteLength(JSON.stringify(pages)) > 384 * 1024) pages.pop();
      await this.zcc.storage.kv.set(cache, pages);
    });
    return { ...page, cached: false, syncedAt };
  }

  async refresh() {
    const bots = (await this.service.store.list()).filter((bot) => bot.autonomy);
    const worker = async () => {
      for (let next = bots.shift(); next; next = bots.shift()) {
        const { id, instanceId } = next;
        await this.service
          .withScheduleLock(id, async () => {
            const current = await this.service.store.get(id);
            if (current?.instanceId === instanceId && current?.autonomy) await this.syncLocked(current);
          })
          .catch(() => {
            /* A lost link is not a transfer. Next tick reuses the persisted generation. */
          });
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, bots.length) }, worker));
  }

  async forget(bot: Bot) {
    if (!bot.instanceId) return;
    await this.writeCache(cacheKey(bot), async () => {
      await this.zcc.storage.kv.delete(keyFor(bot));
      await this.zcc.storage.kv.delete(cacheKey(bot));
    });
  }
}

export function registerAutonomy(zcc: ZccPluginApi, service: BotService, history: History) {
  const controller = new Autonomy(zcc, service, history);
  service.autonomy = controller;
  zcc.rpc.method('autonomyStatus', async (input) =>
    controller.status(await service.requireBot(field(object(input).bot)))
  );
  zcc.rpc.method('desktop.autonomyControl', (input) =>
    controller.control(field(object(input).bot), object(input).action, field(object(input).binding))
  );
  zcc.rpc.method('desktop.autonomyTask', (input) =>
    controller.task(
      field(object(input).bot),
      object(input).requestId,
      object(input).message,
      field(object(input).binding)
    )
  );
  for (const [method, kind] of [
    ['monitorThreads', 'threads'],
    ['monitorThread', 'thread']
  ] as const) {
    zcc.rpc.method(method, (input) => controller.read(field(object(input).bot), kind, object(input)));
  }
  return controller;
}
