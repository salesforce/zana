import type { PluginKvStorage } from '@zana-ai/zcc-plugin-sdk/server';
import { HELPER_ID, HELPER_NAME, HELPER_PERSONALITY } from './helper/shared.js';
import { gmailId, gmailRoutine, newGmailState, type GmailState } from './gmail.js';
import { randomUUID } from 'node:crypto';
import {
  BotValidationError,
  MAX_BOTS,
  MAX_TOPICS_PER_BOT,
  MAX_ROUTINE_RESULT_LENGTH,
  MAX_ROUTINES_PER_BOT,
  findBot,
  newBot,
  newRoutine,
  patchBot,
  patchRoutine,
  slugify,
  type Bot,
  type BotInput,
  type BotPatch,
  type BotRoutine,
  type DirectRoutineDelivery,
  type BotTopic,
  type TopicExecution,
  type RoutineRun,
  type RoutineFinding,
  type RoutineInput
} from './model.js';

const BOTS_KEY = 'bots:v1';
const JOBS_KEY = 'jobs:v1';
const HELPER_PROVISIONED_KEY = 'bots:helper-provisioned';

function atBotLimit(bots: readonly Bot[]): boolean {
  // The separately provisioned assistant has its own slot.
  return bots.length > MAX_BOTS || (bots.length === MAX_BOTS && !bots.some(bot => bot.isPrimaryAssistant));
}
/** Retention cap for finished-job records kept for the Jobs tab. */
export const MAX_JOB_RECORDS_PER_BOT = 50;

export interface BotJob {
  threadId: string;
  botId: string;
  title: string;
  startedAt: number;
  /** Set on the hidden thread of an AI routine run; its result is posted to the main chat by the plugin. */
  routineId?: string;
  /** The run timestamp recorded on the routine, so the result updates that run. */
  runAt?: number;
  gmailStart?: number;
  /** Frozen AI result and destination until the display-only delivery is acknowledged. */
  pendingResult?: { gmail?: GmailState; requestId: string; threadId: string; text: string; result: string; digest?: string; finding?: RoutineFinding; alert?: string };
}

/**
 * KV-backed bot registry. Every read-modify-write runs through one in-process
 * promise chain so concurrent RPC, tool, and routine calls cannot interleave
 * and lose an update. Callers get defensive copies.
 */
export class BotStore {
  private chain: Promise<unknown> = Promise.resolve();
  private cache: Bot[] | null = null;
  private jobsCache: BotJob[] | null = null;
  private helperProvisioned = false;

  constructor(
    private readonly kv: PluginKvStorage,
    private readonly ids: () => string = () => Math.random().toString(36).slice(2, 10),
    private readonly now: () => number = Date.now
  ) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async loadBots(): Promise<Bot[]> {
    if (this.cache) return this.cache;
    const raw = await this.kv.get<unknown>(BOTS_KEY);
    this.cache = Array.isArray(raw)
      ? raw.filter(isBotRecord).map(({ avatar: _legacyAvatar, ...bot }) => bot)
      : [];
    return this.cache;
  }

  private async loadJobs(): Promise<BotJob[]> {
    if (this.jobsCache) return this.jobsCache;
    const raw = await this.kv.get<unknown>(JOBS_KEY);
    this.jobsCache = Array.isArray(raw) ? (raw.filter(isJobRecord) as BotJob[]) : [];
    return this.jobsCache;
  }

  private async saveBots(bots: Bot[]): Promise<void> {
    await this.kv.set(BOTS_KEY, bots);
    this.cache = bots;
  }

  private async saveJobs(jobs: BotJob[]): Promise<void> {
    await this.kv.set(JOBS_KEY, jobs);
    this.jobsCache = jobs;
  }

  async list(): Promise<Bot[]> {
    return this.serialize(async () => structuredClone(await this.loadBots()));
  }

  async get(ref: string): Promise<Bot | undefined> {
    return this.serialize(async () => {
      const bot = findBot(await this.loadBots(), ref);
      return bot ? structuredClone(bot) : undefined;
    });
  }

  /** Synchronous snapshot for instruction providers; empty until first load. */
  snapshot(): readonly Bot[] {
    return this.cache ?? [];
  }

  jobsSnapshot(): readonly BotJob[] {
    return this.jobsCache ?? [];
  }

  async warm(): Promise<void> {
    await this.serialize(async () => {
      await this.loadBots();
      await this.loadJobs();
    });
  }

  async create(input: BotInput): Promise<Bot> {
    return this.serialize(async () => {
      const bots = await this.loadBots();
      if (atBotLimit(bots)) throw new BotValidationError(`at most ${MAX_BOTS} bots are allowed`);
      const draft = newBot(input, 'pending', this.now());
      const slug = slugify(draft.name);
      // Also refuse a slug that is another bot's id (kept from its original name), or refs would resolve to that bot.
      if (bots.some((bot) => slugify(bot.name) === slug || bot.id === slug)) {
        throw new BotValidationError(`a bot named "${draft.name}" already exists`);
      }
      let id = slug;
      while (bots.some((bot) => bot.id === id)) id = `${slug}-${this.ids()}`;
      const bot = { ...draft, id, instanceId: crypto.randomUUID() };
      await this.saveBots([...bots, bot]);
      return structuredClone(bot);
    });
  }

  /** Seed once. If saving the marker fails, the existing bot is detected on retry. */
  async provisionHelper(defaultProjectId: () => Promise<string | undefined>): Promise<void> {
    if (this.helperProvisioned || (this.cache && atBotLimit(this.cache))) return;
    await this.serialize(async () => {
      if (this.helperProvisioned || await this.kv.get(HELPER_PROVISIONED_KEY) === true) {
        this.helperProvisioned = true;
        return;
      }
      const bots = await this.loadBots();
      if (!bots.some(bot => bot.isHelper)) {
        if (atBotLimit(bots)) return;
        const projectId = await defaultProjectId();
        if (!projectId) return; // The Default Project can become available later.
        let name = HELPER_NAME;
        let id = HELPER_ID;
        for (let number = 1; findBot(bots, id); number++) {
          name = number === 1 ? `${HELPER_NAME} (built-in)` : `${HELPER_NAME} (built-in ${number})`;
          id = slugify(name);
        }
        const helper = newBot({ name, personality: HELPER_PERSONALITY, projectId }, id, this.now());
        await this.saveBots([{ ...helper, instanceId: randomUUID(), isHelper: true }, ...bots]);
      }
      await this.kv.set(HELPER_PROVISIONED_KEY, true);
      this.helperProvisioned = true;
    });
  }

  async provisionPrimaryAssistant(defaultProjectId: () => Promise<string | undefined>): Promise<string | undefined> {
    if (this.cache?.some(bot => bot.isPrimaryAssistant && bot.gmailProvisioned)) return;
    return this.serialize(async () => {
      const bots = await this.loadBots();
      const existing = bots.find(bot => bot.isPrimaryAssistant);
      if (existing?.gmailProvisioned) return;
      const routine = gmailRoutine(this.now());
      if (existing) {
        // Keep manually configured monitors (including disabled and renamed copies) intact.
        const configured = existing.routines.some(row => row.id === routine.id || slugify(row.name) === routine.id ||
          (!row.topicThreadId && !row.runAt && (row.kind ?? 'agent') === 'agent' && /\bgmail\b/i.test(row.name + ' ' + row.prompt)));
        if (!configured && existing.routines.length >= MAX_ROUTINES_PER_BOT) return;
        const updated = { ...existing, gmailProvisioned: true as const,
          routines: configured ? existing.routines : [...existing.routines, routine] };
        await this.saveBots(bots.map(bot => bot === existing ? updated : bot));
        return existing.id;
      }
      const projectId = await defaultProjectId();
      if (!projectId) return;
      let id = 'zana-assistant';
      for (let suffix = 2; findBot(bots, id); suffix++) id = `zana-assistant-${suffix}`;
      const assistant = newBot({
        name: 'Zana',
        projectId,
        personality: 'You are Zana, the user’s everyday assistant. Help them think through ideas, plan their work, draft messages and follow up on what you discussed.'
      }, id, this.now());
      await this.saveBots([...bots, { ...assistant, instanceId: randomUUID(), isPrimaryAssistant: true, gmailProvisioned: true, routines: [routine] }]);
      return id;
    });
  }

  private async mutate(ref: string, change: (bot: Bot) => Bot): Promise<Bot> {
    return this.serialize(async () => {
      const bots = await this.loadBots();
      const current = findBot(bots, ref);
      if (!current) throw new BotValidationError(`unknown bot "${ref}"`);
      const next = change(structuredClone(current));
      const slug = slugify(next.name);
      if (slug !== slugify(current.name)
        && bots.some((bot) => bot.id !== current.id && (slugify(bot.name) === slug || bot.id === slug))) {
        throw new BotValidationError(`a bot named "${next.name}" already exists`);
      }
      await this.saveBots(bots.map((bot) => (bot.id === current.id ? next : bot)));
      return structuredClone(next);
    });
  }

  update(ref: string, input: BotPatch, options?: { detachMainThread?: boolean }): Promise<Bot> {
    return this.mutate(ref, (bot) => {
      const next = patchBot(bot, input, this.now());
      if (options?.detachMainThread) {
        delete next.mainThreadId;
        delete next.roleChanged;
      }
      return next;
    });
  }

  setMainThread(ref: string, threadId: string): Promise<Bot> {
    return this.mutate(ref, bot => ({ ...bot, mainThreadId: threadId, updatedAt: this.now() }));
  }

  ensureInstance(bot: Bot): Promise<Bot> {
    return this.mutate(bot.id, current => {
      if (current.id !== bot.id || current.createdAt !== bot.createdAt || current.projectId !== bot.projectId) {
        throw new BotValidationError('The bot changed. Open it again.');
      }
      return { ...current, instanceId: current.instanceId ?? randomUUID() };
    });
  }

  reserveTopic(ref: string, topic: BotTopic): Promise<Bot> {
    return this.mutate(ref, bot => {
      const topics = bot.topics ?? [];
      if (topics.length >= MAX_TOPICS_PER_BOT) {
        throw new BotValidationError(`Each bot can keep up to ${MAX_TOPICS_PER_BOT} topic conversations.`);
      }
      return { ...bot, instanceId: bot.instanceId ?? randomUUID(), topics: [topic, ...topics] };
    });
  }

  bindTopic(ref: string, requestId: string, threadId: string): Promise<Bot> {
    return this.mutate(ref, bot => {
      const topic = bot.topics?.find(row => row.requestId === requestId);
      if (!topic || (topic.threadId && topic.threadId !== threadId)) {
        throw new BotValidationError('The topic reservation has changed.');
      }
      topic.threadId = threadId;
      return bot;
    });
  }

  forgetTopic(ref: string, threadId: string): Promise<Bot> {
    return this.mutate(ref, bot => ({ ...bot, topics: bot.topics?.filter(row => row.threadId !== threadId) }));
  }

  clearRoleChanged(ref: string): Promise<Bot> {
    return this.mutate(ref, bot => {
      if (!bot.roleChanged) return bot;
      delete bot.roleChanged;
      return bot;
    });
  }

  clearMainThread(ref: string, deletedId: string): Promise<Bot> {
    return this.mutate(ref, bot => {
      if (bot.mainThreadId !== deletedId) return bot;
      delete bot.mainThreadId;
      return { ...bot, updatedAt: this.now() };
    });
  }

  async remove(ref: string): Promise<Bot> {
    return this.serialize(async () => {
      const bots = await this.loadBots();
      const bot = findBot(bots, ref);
      if (!bot) throw new BotValidationError(`unknown bot "${ref}"`);
      if (bot.isPrimaryAssistant) throw new BotValidationError('Zana is built in and cannot be deleted.');
      if (bot.isHelper && !this.helperProvisioned) {
        await this.kv.set(HELPER_PROVISIONED_KEY, true);
        this.helperProvisioned = true;
      }
      // Jobs first: if the second write fails the bot still exists and can be deleted again.
      await this.saveJobs((await this.loadJobs()).filter((job) => job.botId !== bot.id));
      await this.saveBots(bots.filter((row) => row.id !== bot.id));
      return structuredClone(bot);
    });
  }

  addRoutine(ref: string, input: RoutineInput, topicThreadId?: string, topicExecution?: TopicExecution): Promise<{ bot: Bot; routine: BotRoutine }> {
    let created: BotRoutine | undefined;
    return this.mutate(ref, (bot) => {
      if (topicThreadId && !bot.topics?.some(topic => topic.threadId === topicThreadId)) throw new BotValidationError('Unknown topic for this bot.');
      if (bot.routines.length >= MAX_ROUTINES_PER_BOT) {
        throw new BotValidationError(`a bot can have at most ${MAX_ROUTINES_PER_BOT} routines`);
      }
      const base = slugify(String(input.name ?? '')) || 'routine';
      if (bot.routines.some((routine) => slugify(routine.name) === base || routine.id === base)) {
        throw new BotValidationError(`${bot.name} already has a routine named "${String(input.name).trim()}"`);
      }
      let id = base;
      while (bot.routines.some((routine) => routine.id === id)) id = `${base}-${this.ids()}`;
      created = newRoutine(input, id);
      if (created.runAt !== undefined && created.runAt <= this.now()) throw new BotValidationError('Choose a time in the future.');
      if (topicThreadId) created.topicThreadId = topicThreadId;
      if (topicExecution) created.topicExecution = topicExecution;
      return { ...bot, routines: [...bot.routines, created], updatedAt: this.now() };
    }).then((bot) => ({ bot, routine: created! }));
  }

  updateRoutine(ref: string, routineRef: string, input: RoutineInput, topicThreadId?: string, topicExecution?: TopicExecution): Promise<Bot> {
    return this.mutate(ref, (bot) => {
      const routine = findRoutine(bot, routineRef);
      if (topicThreadId && routine.topicThreadId !== topicThreadId) throw new BotValidationError('This topic can only manage its own routines.');
      const updated = patchRoutine(routine, input);
      if (updated.gmail && updated.enabled !== routine.enabled) {
        updated.gmail = newGmailState(this.now());
        delete updated.lastAlert;
      }
      if (topicExecution) updated.topicExecution = topicExecution;
      if (updated.runAt !== undefined && updated.runAt <= this.now() &&
        (updated.runAt !== routine.runAt || (!routine.enabled && updated.enabled))) throw new BotValidationError('Choose a time in the future.');
      return {
        ...bot,
        routines: bot.routines.map((row) => (row.id === routine.id ? updated : row)),
        updatedAt: this.now()
      };
    });
  }

  async dismissGmailFollowup(botId: string, threadId: string): Promise<boolean> {
    const id = gmailId(threadId);
    let dismissed = false;
    await this.mutate(botId, bot => {
      const state = bot.routines.find(r => r.gmail)?.gmail;
      if (state?.pending[id]) {
        delete state.pending[id];
        dismissed = true;
      }
      return bot;
    });
    return dismissed;
  }

  removeRoutine(ref: string, routineRef: string, topicThreadId?: string): Promise<Bot> {
    return this.mutate(ref, (bot) => {
      const routine = findRoutine(bot, routineRef);
      if (topicThreadId && routine.topicThreadId !== topicThreadId) throw new BotValidationError('This topic can only manage its own routines.');
      return { ...bot, routines: bot.routines.filter((row) => row.id !== routine.id), updatedAt: this.now() };
    });
  }

  markRoutineRun(botId: string, routineId: string, at: number, status: RoutineRun['status'] = 'sent',
    details: { error?: string; prices?: Record<string, number>; threadId?: string; alert?: string } = {}): Promise<Bot> {
    const run: RoutineRun = {
      at, status, ...(details.error ? { error: details.error.slice(0, 200) } : {}), ...(details.threadId ? { threadId: details.threadId } : {})
    };
    return this.mutate(botId, (bot) => ({
      ...bot,
      routines: bot.routines.map(row => {
        if (row.id !== routineId) return row;
        if (row.gmail && row.gmail.through === undefined && status === 'running') row.gmail.firstScan ??= at;
        const previous = row.runs ?? [];
        // A very fast child can deliver its terminal event before spawn returns to the timer.
        const recorded = status === 'running' && run.threadId && previous.some(entry => entry.threadId === run.threadId);
        return {
          ...row, lastRunAt: at, runs: recorded ? previous : [run, ...previous].slice(0, 5),
          lastAlert: details.alert ?? (status === 'running' || status === 'failed' ? row.lastAlert : undefined),
          ...(row.runAt !== undefined && row.runAt <= at && { enabled: false }),
          ...(details.prices ? { lastPrices: details.prices } : {})
        };
      })
    }));
  }

  stageDirectDelivery(botId: string, routineId: string, delivery: DirectRoutineDelivery): Promise<Bot> {
    return this.mutate(botId, bot => {
      const routine = findRoutine(bot, routineId);
      if (routine.pendingDelivery) throw new BotValidationError('A routine delivery is still pending');
      routine.pendingDelivery = delivery;
      return bot;
    });
  }

  finishDirectDelivery(botId: string, routineId: string, requestId: string): Promise<Bot> {
    return this.mutate(botId, bot => {
      const routine = findRoutine(bot, routineId);
      const delivery = routine.pendingDelivery;
      if (!delivery || delivery.requestId !== requestId) return bot;
      routine.lastRunAt = delivery.at;
      delete routine.lastAlert;
      if (routine.runAt !== undefined && routine.runAt <= delivery.at) routine.enabled = false;
      const run: RoutineRun = { at: delivery.at, status: 'posted', threadId: delivery.threadId };
      routine.runs = [run, ...(routine.runs ?? [])].slice(0, 5);
      if (delivery.prices && routine.kind === 'price' && routine.asset === delivery.asset) {
        routine.lastPrices = delivery.prices;
      }
      delete routine.pendingDelivery;
      return bot;
    });
  }

  /**
   * Settle the run of thread `threadId` (started at `at`): update its status, or
   * record it when the run was pruned, and keep the posted result for the next run.
   */
  finishRoutineRun(botId: string, routineId: string, threadId: string, at: number, status: RoutineRun['status'],
    details: { gmail?: GmailState; error?: string; result?: string; digest?: string; finding?: RoutineFinding; alert?: string } = {}): Promise<Bot> {
    const run: RoutineRun = { at, status, threadId, ...(details.error ? { error: details.error.slice(0, 200) } : {}) };
    return this.mutate(botId, (bot) => ({
      ...bot,
      routines: bot.routines.map(row => {
        if (row.id !== routineId) return row;
        const runs = row.runs ?? [];
        const gmail = details.gmail;
        if (gmail && row.gmail && row.gmail.start === gmail.start) {
          // A dismissal made while delivery was in flight must win.
          for (const [id, watch] of Object.entries(gmail.pending)) {
            if (!row.gmail.pending[id] && row.gmail.recent.includes(watch.message)) delete gmail.pending[id];
          }
          row.gmail = gmail;
        }
        const known = runs.some(r => r.threadId === threadId);
        return {
          ...row,
          runs: known ? runs.map(r => (r.threadId === threadId ? run : r)) : [run, ...runs].slice(0, 5),
          lastAlert: status === 'failed' ? details.alert ?? row.lastAlert : undefined,
          ...(details.finding && { findings: [details.finding, ...(row.findings ?? []).filter(item => item.key !== details.finding?.key)].slice(0, 8) }),
          ...(details.result !== undefined ? { lastResult: details.result.slice(0, MAX_ROUTINE_RESULT_LENGTH), lastDigest: details.digest } : {})
        };
      })
    }));
  }

  async jobs(botId: string): Promise<BotJob[]> {
    return this.serialize(async () => structuredClone((await this.loadJobs()).filter((job) => job.botId === botId)));
  }

  async addJob(job: BotJob): Promise<void> {
    await this.serialize(async () => {
      const previous = await this.loadJobs();
      if (previous.some(row => row.threadId === job.threadId)) return;
      const jobs = [...previous, job];
      // Retention cap: keep the newest records per bot.
      const own = jobs.filter((row) => row.botId === job.botId).sort((a, b) => b.startedAt - a.startedAt);
      const dropped = new Set(own.slice(MAX_JOB_RECORDS_PER_BOT).map((row) => row.threadId));
      await this.saveJobs(jobs.filter((row) => !dropped.has(row.threadId)));
    });
  }

  async removeJob(threadId: string): Promise<boolean> {
    return this.serialize(async () => {
      const jobs = await this.loadJobs();
      if (!jobs.some((job) => job.threadId === threadId)) return false;
      await this.saveJobs(jobs.filter((job) => job.threadId !== threadId));
      return true;
    });
  }

  async stageRoutineResult(threadId: string, delivery: NonNullable<BotJob['pendingResult']>): Promise<void> {
    await this.serialize(async () => {
      const jobs = await this.loadJobs();
      const run = jobs.find(row => row.threadId === threadId && row.routineId);
      if (!run) throw new BotValidationError('The routine run is unavailable.');
      if (!run.pendingResult) await this.saveJobs(jobs.map(row => row === run ? { ...row, pendingResult: delivery } : row));
    });
  }
}

export function findRoutine(bot: Bot, ref: string): BotRoutine {
  const needle = ref.trim();
  const slug = slugify(needle);
  const routine = bot.routines.find((row) => row.id === needle)
    ?? bot.routines.find((row) => row.name.toLowerCase() === needle.toLowerCase())
    ?? (slug ? bot.routines.find((row) => slugify(row.name) === slug) : undefined);
  if (!routine) throw new BotValidationError(`unknown routine "${ref}" on bot ${bot.name}`);
  return routine;
}

function isBotRecord(value: unknown): value is Bot & { avatar?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && typeof row.name === 'string' && typeof row.projectId === 'string'
    && Array.isArray(row.routines);
}

function isJobRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.threadId === 'string' && typeof row.botId === 'string' && typeof row.startedAt === 'number'
    && (row.routineId === undefined || typeof row.routineId === 'string');
}
