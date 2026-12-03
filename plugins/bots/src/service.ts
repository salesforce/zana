import { createHash, randomUUID } from 'node:crypto';
import { profileBot, profileBotId } from './profile-templates.js';
import { recordThreadInstructions, jobThreadInstructions, mainThreadInstructions, routineThreadInstructions, topicThreadInstructions, webhookThreadInstructions } from './instructions.js';
import type { PluginSdkThreadSpawnArgs, PluginSdkThreadSummary, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import {
  BotValidationError,
  MAX_ACTIVE_JOBS_PER_BOT,
  MAX_ROUTINE_RESULT_LENGTH,
  MAX_PROMPT_LENGTH,
  displayLabel,
  inboundDelivery,
  isNoChange,
  routineRunDelivery,
  jobDelivery,
  patchBot,
  roleChangeNotice,
  replyDelivery,
  routineDelivery,
  validatePrompt,
  webhookBotInstanceId,
  webhookRoutineDelivery,
  type Delivery,
  type Bot,
  type BotInput,
  type BotPatch,
  type BotRoutine,
  type DirectRoutineDelivery,
  type TopicExecution,
  type RoutineInput
} from './model.js';
import { runDirectRoutine } from './direct-routines.js';
import { zonedCronMatches } from './cron.js';
import { ACTIVE_STATUSES, readBotActivity } from './activity.js';
import { TrustLedger } from './policy.js';
import { BotStore, findRoutine, type BotJob, type WebhookReceipt } from './store.js';
import { createTopic, recoverTopics, scheduledTopicOptions, topicJobOptions, topicTitle, type TopicItem } from './topics.js';
import { submitJob } from './job-submissions.js';
import { readJobStatus, unrelatedJob } from './job-status.js';
import { channelPostView, type BotChannelStore, type StoredChannelPost } from './channel.js';
import { parseChannelSubmission } from './channel-submission.js';

export const BOTS_CHANGED_CHANNEL = 'bots:changed';
/** Routine minutes re-checked after a late or skipped tick (or a restart). */
export const TICK_CATCH_UP_MINUTES = 10;
const LAST_TICK_KEY = 'routines:lastTickAt';
const TOPIC_PERMISSION_RANK: Record<TopicExecution['permissionMode'], number> = { 'accept-edits': 0, auto: 1, full: 2 };
const WEBHOOK_DELIVERY_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_WEBHOOK_PAYLOAD_BYTES = 16 * 1024;
const CHANNEL_REQUEST_ID = /^[A-Za-z0-9._~-]{1,128}$/;

export interface WebhookDeliveryInput {
  botId: string;
  botInstanceId: string;
  routineId: string;
  deliveryId: string;
  payload: Record<string, unknown>;
  projectId?: string;
  hostId?: string | null;
  test?: boolean;
}

export interface WebhookDeliveryResult {
  status: 'test' | 'accepted' | 'duplicate';
  threadId?: string;
}

export class BotWebhookError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'BotWebhookError';
  }
}

export type BotsApi = Pick<ZccPluginApi, 'sdk' | 'realtime' | 'log' | 'pluginId'>;

/** Ask the human to approve a change to a bot or its routines. */
export type Approver = (request: { bot: Bot; summary: string }) => Promise<boolean>;

/**
 * Who is asking. `user` is a human surface (Bots panel, a terminal `zcc bots`).
 * `agent` is a tool call or `zcc bots` run from a thread shell.
 */
export type Sender = { kind: 'user'; via: string } | { kind: 'agent'; threadId: string; approve?: Approver };

export type ThreadRole =
  | { kind: 'main'; bot: Bot; channelPost?: StoredChannelPost }
  | { kind: 'topic'; bot: Bot; title: string }
  | { kind: 'job'; bot: Bot; fromTopic?: boolean }
  | { kind: 'routine'; bot: Bot }
  | { kind: 'webhook'; bot: Bot; routineId: string }
  | { kind: 'thread' };

export type SessionRole = ThreadRole | { kind: 'record'; bot?: Bot };

/** Hidden threads a bot runs for itself: they act for the bot but cannot reach other bots or change any. */
export function isBackground(role: ThreadRole): role is Extract<ThreadRole, { kind: 'job' | 'routine' | 'webhook' }> {
  return role.kind === 'job' || role.kind === 'routine' || role.kind === 'webhook';
}

export interface BotJobView extends BotJob {
  status: string;
  archived: boolean;
}

export interface BotView extends Bot {
  mainThreadStatus: string | null;
  activeJobs: number;
}

/** Minute key in host local time; routines fire at most once per matching minute. */
export function minuteKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}T${date.getHours()}:${date.getMinutes()}`;
}

export class BotService {
  /** Per-bot chain so two concurrent deliveries cannot both create a main thread. */
  private readonly deliveries = new Map<string, Promise<unknown>>();
  private readonly firing = new Map<string, Promise<{ threadId: string } | null>>();
  private webhookRemoved?: (bot: Bot, routineId: string) => Promise<void>;
  private webhookEnabledChanged?: (botId: string, routineId: string) => Promise<void>;
  readonly trust: TrustLedger;

  constructor(
    private readonly zcc: BotsApi,
    readonly store: BotStore,
    private readonly cronMatches: (expr: string, date: Date) => boolean,
    private readonly channels: BotChannelStore,
    private readonly now: () => number = Date.now,
    private readonly kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> } = memoryKv()
  ) {
    this.trust = new TrustLedger(now);
  }

  changed(botId?: string): void {
    this.zcc.realtime.publish(BOTS_CHANGED_CHANNEL, botId ? { botId } : {});
  }

  /**
   * The spawn metadata covers the first turn, which starts before the new
   * thread id is recorded on the bot or its job list.
   */
  roleFor(threadId: string | undefined, metadata: Record<string, unknown>): SessionRole {
    const bots = this.store.snapshot();
    const tagged = typeof metadata.botId === 'string' ? bots.find((bot) => bot.id === metadata.botId) : undefined;
    if (metadata.botRole === 'channel') {
      if (!tagged || metadata.botInstanceId !== webhookBotInstanceId(tagged) || typeof metadata.postId !== 'string') return { kind: 'thread' };
      const post = this.channels.find(webhookBotInstanceId(tagged), metadata.postId);
      return post && (!post.threadId || !threadId || post.threadId === threadId)
        ? { kind: 'main', bot: tagged, channelPost: post }
        : { kind: 'thread' };
    }
    if (metadata.botRole === 'record') {
      const bot = tagged && metadata.botCreatedAt === tagged.createdAt && metadata.botInstanceId === tagged.instanceId
        ? tagged : undefined;
      return { kind: 'record', bot };
    }
    if (tagged && (metadata.botRole === 'topic' || metadata.botRole === 'job') && metadata.topicRequestId) {
      const topic = tagged.topics?.find(row => row.requestId === metadata.topicRequestId);
      if (!topic || !tagged.instanceId || tagged.instanceId !== metadata.botInstanceId ||
        (metadata.botRole === 'topic' && topic.threadId && threadId !== topic.threadId)) return { kind: 'thread' };
      if (typeof metadata.botName !== 'string' || typeof metadata.personality !== 'string') return { kind: 'thread' };
      const snapshot = { ...tagged, name: metadata.botName, personality: metadata.personality };
      return metadata.botRole === 'topic'
        ? { kind: 'topic', bot: snapshot, title: topic.title }
        : { kind: 'job', bot: snapshot, fromTopic: true };
    }
    if (metadata.botRole === 'webhook') {
      return tagged && webhookBotInstanceId(tagged) === metadata.botInstanceId && typeof metadata.routineId === 'string'
        ? { kind: 'webhook', bot: tagged, routineId: metadata.routineId } : { kind: 'thread' };
    }
    if (tagged && metadata.botRole === 'main') return { kind: 'main', bot: tagged };
    if (tagged && metadata.botRole === 'job') return { kind: 'job', bot: tagged };
    if (tagged && metadata.botRole === 'routine') return { kind: 'routine', bot: tagged };
    const channelPost = threadId ? this.channels.byThread(threadId) : undefined;
    const channelBot = channelPost && this.botForChannelPost(channelPost);
    if (channelBot && channelPost) return { kind: 'main', bot: channelBot, channelPost };
    return threadId ? this.roleOf(threadId) : { kind: 'thread' };
  }

  instructionsFor(role: SessionRole): string | null {
    if (role.kind === 'record') return role.bot ? recordThreadInstructions(role.bot) : null;
    if (role.kind === 'main') return role.channelPost ? this.channelInstructions(role.bot, role.channelPost) : mainThreadInstructions(role.bot);
    if (role.kind === 'topic') return topicThreadInstructions(role.bot);
    if (role.kind === 'job') return jobThreadInstructions(role.bot, role.fromTopic);
    if (role.kind === 'routine') return routineThreadInstructions(role.bot);
    if (role.kind === 'webhook') return webhookThreadInstructions(role.bot);
    return null;
  }

  /** The bot whose main thread is `threadId`. */
  botForMainThread(threadId: string): Bot | undefined {
    return this.store.snapshot().find((bot) => bot.mainThreadId === threadId);
  }

  private botForChannelPost(post: StoredChannelPost): Bot | undefined {
    return this.store.snapshot().find(bot => webhookBotInstanceId(bot) === post.botInstanceId);
  }

  private interactiveBot(threadId: string): Bot | undefined {
    const main = this.botForMainThread(threadId);
    if (main) return main;
    const post = this.channels.byThread(threadId);
    return post && this.botForChannelPost(post);
  }

  private channelInstructions(bot: Bot, post: StoredChannelPost): string {
    return mainThreadInstructions(bot, { ...(post.author === 'bot' && { postedText: post.text }) });
  }

  /** Whether `threadId` is a bot's main thread, one of its jobs, or any other thread. */
  roleOf(threadId: string): ThreadRole {
    const main = this.interactiveBot(threadId);
    if (main) return { kind: 'main', bot: main };
    for (const bot of this.store.snapshot()) {
      const topic = bot.topics?.find(row => row.threadId === threadId);
      if (topic) return { kind: 'topic', bot, title: topic.title };
    }
    const job = this.store.jobsSnapshot().find((row) => row.threadId === threadId);
    const owner = job ? this.store.snapshot().find((bot) => bot.id === job.botId) : undefined;
    if (!owner) return { kind: 'thread' };
    if (job!.routineId && job!.webhook) return { kind: 'webhook', bot: owner, routineId: job!.routineId };
    return job!.routineId ? { kind: 'routine', bot: owner } : { kind: 'job', bot: owner };
  }

  /** The bot a thread acts as: its main thread or one of its routine runs. */
  botActingAs(threadId: string): Bot | undefined {
    const role = this.roleOf(threadId);
    return role.kind === 'main' || role.kind === 'routine' || role.kind === 'topic' ? role.bot : undefined;
  }

  async create(input: BotInput): Promise<Bot> {
    const projectId = typeof input.projectId === 'string' && input.projectId.trim()
      ? input.projectId.trim()
      : await this.defaultProjectId();
    await this.checkTargets({ ...input, projectId });
    const bot = await this.store.create({ ...input, projectId });
    this.changed(bot.id);
    return bot;
  }

  async update(ref: string, input: BotPatch): Promise<Bot> {
    const target = await this.requireBot(ref);
    return this.serialize(target.id, async () => {
      const bot = await this.requireBot(target.id);
      const next = patchBot(bot, input, this.now());
      const routeChanged = bot.hostId !== next.hostId || (bot.projectId !== next.projectId && Boolean(bot.hostId || next.hostId));
      const project = await this.checkTargets(input, routeChanged || input.hostId !== undefined ? next : undefined);
      let detachMainThread = false;
      if (routeChanged) {
        const main = bot.mainThreadId ? await this.thread(bot.mainThreadId) : null;
        const nextHostId = next.hostId ?? project?.executionMachines?.find(machine => machine.isDefault)?.id;
        if (!main || main.hostId !== nextHostId || main.projectId !== next.projectId) {
          const activeJobs = (await this.allJobs(bot.id)).some(job => !job.archived && (ACTIVE_STATUSES.has(job.status) || job.status === 'unknown'));
          if (activeJobs || (main && ACTIVE_STATUSES.has(main.status))) {
            throw new BotValidationError('Wait for the bot’s active work to finish before changing its machine.');
          }
          detachMainThread = Boolean(bot.mainThreadId);
        }
      }
      const updated = await this.store.update(bot.id, input, { detachMainThread });
      this.changed(bot.id);
      return updated;
    });
  }

  /** Projects and providers must be registered on this host: they decide where a full-permission bot runs. */
  private async checkTargets(input: BotInput, target?: Pick<Bot, 'projectId' | 'hostId'>) {
    const hostId = input.hostId === undefined ? undefined : this.parseHostId(input.hostId);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : target?.projectId;
    let project;
    if (projectId) {
      const projects = await this.zcc.sdk.projects.list();
      project = projects.find(row => row.id === projectId);
      if (!project && (input.projectId !== undefined || input.hostId !== undefined)) throw new BotValidationError(`unknown project "${projectId}"`);
    }
    if (hostId && !project?.executionMachines?.some(machine => machine.id === hostId)) {
      throw new BotValidationError('Choose a machine with a registered checkout for this project.');
    }
    const providerId = typeof input.providerId === 'string' ? input.providerId.trim() : '';
    if (providerId) {
      const providers = await this.zcc.sdk.providers.list();
      if (!providers.some((row) => row.id === providerId)) throw new BotValidationError(`unknown provider "${providerId}"`);
    }
    return project;
  }

  private parseHostId(value: unknown): string {
    if (typeof value !== 'string' || value.length > 256) throw new BotValidationError('Invalid machine ID.');
    return value.trim();
  }

  private async executionTarget(bot: Bot): Promise<{ projectId: string; hostId?: string }> {
    const { projectId, hostId } = bot;
    if (!hostId) return { projectId };
    const project = (await this.zcc.sdk.projects.list()).find(row => row.id === projectId);
    const machine = project?.executionMachines?.find(row => row.id === hostId);
    if (!machine) throw new BotValidationError('The bot’s machine or project checkout is unavailable. Check its Machine setting.');
    if (!machine.connected) throw new BotValidationError(`${machine.name} is offline. Try again when it reconnects.`);
    return { projectId, hostId };
  }

  async remove(ref: string, options: { archiveThreads?: boolean } = {}): Promise<Bot> {
    const bot = await this.requireBot(ref);
    const removed = await this.serialize(`routines:${bot.id}`, () => this.serialize(bot.id, () => this.removeBot(bot.id, options)));
    await Promise.all(removed.routines.map(routine => this.revokeWebhook(removed, routine)));
    return removed;
  }

  private async removeBot(id: string, options: { archiveThreads?: boolean }): Promise<Bot> {
    const bot = await this.requireBot(id);
    const jobs = await this.store.jobs(id);
    await this.store.remove(id);
    const channelThreads = this.channels.remove(webhookBotInstanceId(bot));
    if (options.archiveThreads) {
      for (const threadId of [bot.mainThreadId, ...(bot.topics ?? []).map(row => row.threadId), ...channelThreads, ...jobs.map((job) => job.threadId)]) {
        if (!threadId) continue;
        await this.zcc.sdk.threads.archive({ threadId }).catch((error: unknown) => {
          this.zcc.log.warn(`could not archive ${threadId}: ${errorMessage(error)}`);
        });
      }
    }
    this.changed(bot.id);
    return bot;
  }

  async requireBot(ref: string): Promise<Bot> {
    const bot = await this.store.get(ref);
    if (!bot) throw new BotValidationError(`unknown bot "${ref}"`);
    return bot;
  }

  async view(bot: Bot): Promise<BotView> {
    const main = bot.mainThreadId ? await this.peek(bot.mainThreadId) : null;
    const jobs = await this.jobs(bot.id);
    return {
      ...bot,
      mainThreadStatus: main === 'unknown' ? 'unknown' : main ? main.status : null,
      activeJobs: jobs.filter((job) => !job.archived && ACTIVE_STATUSES.has(job.status)).length
    };
  }

  async profileBotById(ref: string): Promise<Bot> {
    const bot = (await this.store.list()).find(b => profileBotId(b) === ref);
    if (!bot) throw new BotValidationError('This pinned bot is unavailable. Choose another bot in Customize view.');
    return bot;
  }

  async openProfileMainThread(ref: string): Promise<string> {
    const target = await this.profileBotById(ref);
    return this.serialize(target.id, async () => {
      const bot = await this.profileBotById(ref);
      return (await this.openMainThreadNow(bot.id)).threadId;
    });
  }

  async recordThread(ref: string, page: import('@zana-ai/zcc-domain/thread-runtime').PluginPageContext, send?: { prompt: string; requestId: string }): Promise<string | null> {
    const target = await this.profileBotById(ref);
    return this.serialize(target.id, async () => this.openRecordThread(await this.profileBotById(ref), page, send));
  }

  async listChannel(ref: string, before?: string) {
    const bot = await this.requireBot(ref);
    const { id, name, color, mainThreadId, projectId, hostId, providerId, model } = bot;
    return { bot: { id, name, color, mainThreadId, projectId, hostId, providerId, model }, ...this.channels.list(webhookBotInstanceId(bot), before) };
  }

  async postInChannel(ref: string, requestId: string, draft: { text?: unknown; input?: unknown; execution?: unknown }) {
    if (!CHANNEL_REQUEST_ID.test(requestId)) throw new BotValidationError('Invalid post request ID.');
    if (draft.input !== undefined && draft.text !== undefined) throw new BotValidationError('Send one channel message format.');
    const { text, submission } = draft.input === undefined
      ? { text: validatePrompt(draft.text, 'message'), submission: undefined }
      : parseChannelSubmission(draft.input, draft.execution);
    if (submission && !this.zcc.sdk.threads.sendInput) {
      throw new BotValidationError('Update Zana to send from the thread composer.');
    }
    const target = await this.requireBot(ref);
    return this.serialize(target.id, async () => {
      const bot = await this.requireBot(target.id);
      const post = this.channels.add(webhookBotInstanceId(bot), {
        id: 'user:' + requestId, text, author: 'user', createdAt: this.now()
      }, submission);
      this.changed(bot.id);
      return { post: channelPostView(await this.openChannelPostNow(bot, post)) };
    });
  }

  async openChannelPost(ref: string, postId: string): Promise<{ threadId: string }> {
    const target = await this.requireBot(ref);
    return this.serialize(target.id, async () => {
      const bot = await this.requireBot(target.id);
      const post = this.channels.find(webhookBotInstanceId(bot), postId);
      if (!post) throw new BotValidationError('This post is unavailable in this bot channel.');
      const { threadId } = await this.openChannelPostNow(bot, post);
      return { threadId };
    });
  }

  private async openChannelPostNow(bot: Bot, post: StoredChannelPost): Promise<StoredChannelPost & { threadId: string }> {
    const threads = this.zcc.sdk.threads;
    const submission = post.startState === 'pending' ? this.channels.pendingSubmission(post) : undefined;
    const sendInput = threads.sendInput;
    if (submission && !sendInput) throw new BotValidationError('Update Zana to send from the thread composer.');
    const existing = post.threadId ? await this.thread(post.threadId) : null;
    let threadId;
    if (existing && existing.deletedAt == null) {
      if (existing.originPluginId != null && existing.originPluginId !== this.zcc.pluginId) {
        throw new BotValidationError('This conversation no longer belongs to the bot channel.');
      }
      if (existing.archivedAt != null) await threads.unarchive({ threadId: existing.id });
      threadId = existing.id;
    } else {
      const target = await this.executionTarget(bot);
      const providerId = submission?.execution?.providerId ?? bot.providerId;
      const model = submission?.execution?.model ?? (providerId === bot.providerId ? bot.model : undefined);
      if (post.threadId) this.channels.unlink(post.threadId);
      const { id } = await threads.spawn({
        ...target,
        deferFirstTurn: true,
        title: `${bot.name} · ${displayLabel(post.text, 'Thread')}`,
        permissionMode: submission?.execution?.permissionMode ?? 'full',
        visibility: 'visible',
        ...(providerId ? { providerId } : { harness: 'project-default' }),
        ...(model && { model }),
        ...(submission?.execution?.reasoningLevel && { reasoningLevel: submission.execution.reasoningLevel }),
        ...(submission?.execution?.serviceTier && { serviceTier: submission.execution.serviceTier }),
        pluginMetadata: { botId: bot.id, botInstanceId: webhookBotInstanceId(bot), botRole: 'channel', postId: post.id }
      });
      try {
        if (post.startState !== 'pending') await threads.postMessage?.({ threadId: id, text: post.text });
        this.channels.bind(post, id);
      } catch (error) {
        await threads.archive({ threadId: id }).catch(() => undefined);
        throw error;
      }
      threadId = id;
      this.changed(bot.id);
    }
    if (post.startState === 'pending') {
      // Persist the binding before dispatch. An uncertain dispatch must never start a second turn on retry.
      this.channels.start(post, 'dispatching');
      try {
        const delivery = inboundDelivery(post.text, { kind: 'user', via: 'Bot channel' });
        if (submission && sendInput) {
          const { providerId: _, ...execution } = submission.execution ?? {};
          await sendInput({
            threadId,
            input: submission.input,
            execution,
            source: delivery.source,
            agentContext: delivery.agentContext,
            mode: 'queue-if-active'
          });
        } else {
          await threads.send({ threadId, ...this.wire(delivery), mode: 'queue-if-active' });
        }
        this.channels.start(post, 'started');
      } catch (error) {
        this.zcc.log.warn(`could not confirm the first turn of bot channel thread ${threadId}: ${errorMessage(error)}`);
        throw new BotValidationError('The post was saved. Open its thread to check whether the bot received it.');
      }
      this.changed(bot.id);
    }
    return { ...post, threadId };
  }

  private publishRoutinePost(bot: Bot, routine: BotRoutine, id: string, text: string): void {
    if (routine.topicThreadId) return;
    this.channels.add(webhookBotInstanceId(bot), {
      id, text: text.slice(0, MAX_PROMPT_LENGTH), author: 'bot', createdAt: this.now(),
      source: routine.trigger === 'webhook' ? 'webhook' : 'routine', sourceLabel: routine.name
    });
    this.changed(bot.id);
  }

  private async openRecordThread(bot: Bot, page: import('@zana-ai/zcc-domain/thread-runtime').PluginPageContext, send?: { prompt: string; requestId: string }): Promise<string | null> {
    const resolve = this.zcc.sdk.threads.recordConversation;
    if (!resolve) throw new BotValidationError('Update Zana to start a record conversation.');
    // The record provider authorizes the resource on the host. Compatibility controls which bot actions are offered.
    const item = page?.page?.mention?.itemId;
    const kind = page?.page?.mention?.providerId === 'crm-record' && typeof item === 'string' ? item.split('~')[0] : undefined;
    const qualified = kind && page.pluginId + '/' + kind.charAt(0).toUpperCase() + kind.slice(1);
    if (!qualified || !profileBot(bot).recordKinds.includes(qualified)) throw new BotValidationError('This bot does not support that record type.');
    const threadId = await resolve({ ...await this.executionTarget(bot), assistantId: profileBotId(bot), page, send,
      title: bot.name + ' · ' + page.page?.title, ...(bot.providerId ? { providerId: bot.providerId } : { harness: 'project-default' as const }),
      ...(bot.model && { model: bot.model }), pluginMetadata: { botId: bot.id, botCreatedAt: bot.createdAt, ...(bot.instanceId && {botInstanceId:bot.instanceId}), botRole: 'record' } });
    if (threadId && !send) {
      const thread = await this.thread(threadId);
      if (thread?.archivedAt != null) await this.zcc.sdk.threads.unarchive({ threadId });
    }
    return threadId;
  }

  async listViews(): Promise<BotView[]> {
    const bots = await this.store.list();
    return Promise.all(bots.map((bot) => this.view(bot)));
  }

  activity(projectId: string | null) {
    return readBotActivity(this.store.snapshot(), this.store.jobsSnapshot(), id => this.peek(id), this.now(), projectId);
  }

  private async allJobs(botId: string): Promise<BotJobView[]> {
    const jobs = await this.store.jobs(botId);
    const views = await Promise.all(jobs.map(async (job) => {
      const thread = await this.peek(job.threadId);
      if (thread === 'unknown') return { ...job, status: 'unknown', archived: false };
      if (!thread) return null;
      return { ...job, status: thread.status, archived: thread.archivedAt != null };
    }));
    return views.filter((job): job is BotJobView => job !== null).sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Background jobs the bot started itself; routine runs are tracked on their routine instead. */
  async jobs(botId: string): Promise<BotJobView[]> {
    return (await this.allJobs(botId)).filter(job => !job.routineId);
  }

  async jobStatus(originId: string, threadId: string, expectedFiles?: unknown) {
    const role = this.roleOf(originId);
    if (role.kind !== 'main' && role.kind !== 'topic') throw unrelatedJob();
    const jobs = await this.store.jobs(role.bot.id);
    if (!jobs.some(job => job.threadId === threadId && !job.routineId && job.startedAt >= role.bot.createdAt)) throw unrelatedJob();
    return readJobStatus(this.zcc.sdk.threads, this.zcc.pluginId, originId, threadId, expectedFiles);
  }

  /** Opening and messaging share a queue so they can never create two main threads. */
  async openMainThread(ref: string, delivery?: Delivery): Promise<{ bot: Bot; threadId: string; created: boolean }> {
    const text = delivery && { ...delivery, prompt: validatePrompt(delivery.prompt, 'message') };
    const target = await this.requireBot(ref);
    return this.serialize(target.id, () => this.openMainThreadNow(target.id, text));
  }

  async createTopic(ref: string, requestId: unknown, title?: unknown): Promise<{ threadId: string }> {
    const bot = await this.requireBot(ref);
    return this.serialize(bot.id, async () => {
      const topic = await createTopic(this.zcc.sdk, this.zcc.pluginId, this.store, await this.requireBot(bot.id), requestId, topicTitle(title), this.now());
      this.changed(bot.id);
      return topic;
    });
  }

  async topics(ref: string): Promise<TopicItem[]> {
    const bot = await this.requireBot(ref);
    const current = bot.topics?.some(topic => !topic.threadId)
      ? await this.serialize(bot.id, async () => recoverTopics(this.zcc.sdk, this.zcc.pluginId, this.store, await this.requireBot(bot.id)))
      : bot;
    return (current.topics ?? []).flatMap(({ threadId, title, createdAt }) => threadId ? [{ threadId, title, createdAt }] : []);
  }

  async openTopic(ref: string, threadId: string): Promise<{ threadId: string }> {
    const bot = await this.requireBot(ref);
    if (!bot.topics?.some(row => row.threadId === threadId)) throw new BotValidationError('Unknown topic for this bot.');
    const thread = await this.thread(threadId);
    if (!thread || thread.deletedAt != null) throw new BotValidationError('This topic thread has been deleted.');
    if (thread.archivedAt != null) await this.zcc.sdk.threads.unarchive({ threadId });
    return { threadId };
  }

  private async openMainThreadNow(botId: string, delivery?: Delivery): Promise<{ bot: Bot; threadId: string; created: boolean }> {
    const bot = await this.requireBot(botId);
    const existing = bot.mainThreadId ? await this.thread(bot.mainThreadId) : null;
    if (existing && existing.deletedAt == null) {
      if (existing.archivedAt != null) await this.zcc.sdk.threads.unarchive({ threadId: existing.id });
      if (delivery) {
        await this.executionTarget(bot);
        const message = bot.roleChanged ? { ...delivery, agentContext: `${roleChangeNotice(bot)}\n${delivery.agentContext}` } : delivery;
        await this.zcc.sdk.threads.send({ threadId: existing.id, ...this.wire(message), mode: 'queue-if-active' });
        if (bot.roleChanged) return { bot: await this.store.clearRoleChanged(bot.id), threadId: existing.id, created: false };
      }
      return { bot, threadId: existing.id, created: false };
    }
    const spawned = await this.zcc.sdk.threads.spawn({
      ...await this.executionTarget(bot),
      ...(delivery ? this.wire(delivery) : { deferFirstTurn: true }),
      title: bot.name,
      permissionMode: 'full',
      visibility: 'visible',
      ...(bot.providerId ? { providerId: bot.providerId } : { harness: 'project-default' as const }),
      ...(bot.model ? { model: bot.model } : {}),
      pluginMetadata: { botId: bot.id, botRole: 'main' }
    });
    if (bot.roleChanged) await this.store.clearRoleChanged(bot.id);
    const updated = await this.store.setMainThread(bot.id, spawned.id);
    this.changed(bot.id);
    return { bot: updated, threadId: spawned.id, created: true };
  }

  /** Message a bot. Agent deliveries are rate limited, and background jobs cannot send them. */
  async send(ref: string, message: string, from: Sender) {
    const bot = await this.requireBot(ref);
    const text = validatePrompt(message, 'message');
    if (from.kind === 'user') return this.openMainThread(bot.id, inboundDelivery(text, { kind: 'user', via: from.via }));
    const role = this.roleOf(from.threadId);
    if (isBackground(role)) throw new BotValidationError('background jobs cannot message bots; put it in your final answer instead');
    if ((role.kind === 'main' || role.kind === 'topic') && role.bot.id === bot.id) {
      throw new BotValidationError('a bot cannot message itself; just continue in this thread');
    }
    if (!this.trust.takeDelivery(from.threadId, bot.id)) {
      throw new BotValidationError(`too many messages to ${bot.name} from this thread; try again later`);
    }
    const source = role.kind === 'main' || role.kind === 'topic'
      ? { kind: 'bot' as const, bot: role.bot, threadId: from.threadId }
      : { kind: 'thread' as const, threadId: from.threadId, title: await this.titleOf(from.threadId) };
    const result = await this.openMainThread(bot.id, inboundDelivery(text, source));
    this.trust.allowReply(bot.id, from.threadId);
    return result;
  }

  /**
   * Which bot a routine call may touch. Humans: any. A bot main thread: only
   * itself. Background jobs: none. Other threads: read freely, change with approval.
   */
  async routineTarget(from: Sender, ref: string | undefined, mutating: boolean, routineRef?: string): Promise<Bot> {
    if (from.kind === 'user') return this.requireBot(ref ?? '');
    const role = this.roleOf(from.threadId);
    if (isBackground(role)) throw new BotValidationError('background jobs cannot manage routines');
    if (role.kind === 'topic') {
      if (ref && (await this.requireBot(ref)).id !== role.bot.id) throw new BotValidationError('This topic can only manage its own routines.');
      const scoped = { ...role.bot, routines: role.bot.routines.filter(row => row.topicThreadId === from.threadId) };
      if (routineRef) findRoutine(scoped, routineRef);
      return scoped;
    }
    if (role.kind === 'main') {
      if (ref && (await this.store.get(ref))?.id !== role.bot.id) {
        throw new BotValidationError('a bot can only manage its own routines: message that bot with bot_send and let it decide. Do not ask the user');
      }
      return role.bot;
    }
    if (!ref) throw new BotValidationError('bot is required outside a bot main thread');
    const bot = await this.requireBot(ref);
    if (mutating) await this.authorizeManage(from, bot);
    return bot;
  }

  /** Changing a bot's definition or routines from an agent turn needs a human approval. */
  async authorizeManage(from: Sender, bot: Bot): Promise<void> {
    if (from.kind === 'user') return;
    const role = this.roleOf(from.threadId);
    if (isBackground(role)) throw new BotValidationError('background jobs cannot change bots');
    if (role.kind === 'topic') throw new BotValidationError('Manage bot settings from its Home chat.');
    if (role.kind === 'main' && role.bot.id === bot.id) return;
    if (role.kind === 'main') throw new BotValidationError(`a bot can only change itself: message ${bot.name} with bot_send and let it decide. Do not ask the user`);
    if (this.trust.hasManageGrant(from.threadId, bot.id)) return;
    if (!from.approve) {
      throw new BotValidationError(
        `not approved: changing ${bot.name} from a thread needs a person's approval. ` +
        'Use the bot_routines tool (it asks for approval), or ask them to do it from the Bots panel or a terminal.'
      );
    }
    const summary = `Let this thread change ${bot.name}: its personality, settings and routines. The bot runs with full permissions.`;
    if (!(await from.approve({ bot, summary }))) {
      throw new BotValidationError(
        `not approved: a person must allow this thread to change ${bot.name}. ` +
        'Ask them to approve the request, or to do it from the Bots panel.'
      );
    }
    this.trust.grantManage(from.threadId, bot.id);
  }

  /** A bot answering a thread that messaged it recently. */
  async reply(fromThreadId: string, targetThreadId: string, message: string): Promise<{ threadId: string }> {
    const bot = this.interactiveBot(fromThreadId);
    if (!bot) throw new BotValidationError('bot_reply can only be called from a bot main thread');
    const target = targetThreadId.trim();
    if (!target) throw new BotValidationError('threadId is required');
    if (target === fromThreadId) throw new BotValidationError('a bot cannot reply to itself');
    const text = validatePrompt(message, 'message');
    if (!this.trust.takeReply(bot.id, target)) {
      throw new BotValidationError('you can only reply to a thread that messaged you in the last day (a few replies per message)');
    }
    if (!this.trust.takeDelivery(fromThreadId, target)) throw new BotValidationError('too many replies to that thread; try again later');
    const thread = await this.thread(target);
    if (!thread || thread.deletedAt) throw new BotValidationError(`unknown thread "${target}"`);
    if (thread.archivedAt != null) throw new BotValidationError('that thread is archived');
    // Land in the running turn (or start one) instead of waiting in the queue for "Send now".
    await this.zcc.sdk.threads.send({ threadId: target, ...this.wire(replyDelivery({ ...bot, mainThreadId: fromThreadId }, text)), mode: 'steer-if-active' });
    return { threadId: target };
  }

  /** Run a hidden job under its originating chat. All chats of a bot share its concurrency limit. */
  async startJob(fromThreadId: string, input: { prompt?: unknown; title?: unknown; requestId?: unknown }): Promise<{ threadId: string }> {
    const role = this.roleOf(fromThreadId);
    const key = role.kind === 'main' || role.kind === 'topic' ? role.bot.id : fromThreadId;
    return this.serialize(key, () => this.startJobNow(fromThreadId, input));
  }

  private async startJobNow(fromThreadId: string, input: { prompt?: unknown; title?: unknown; requestId?: unknown }): Promise<{ threadId: string }> {
    const role = this.roleOf(fromThreadId);
    if (role.kind !== 'main' && role.kind !== 'topic') throw new BotValidationError('bot_job_start can only be called from a bot main thread or topic');
    const bot = role.bot;
    const prompt = validatePrompt(input.prompt);
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : prompt.split('\n')[0]!.slice(0, 80);
    const delivery = jobDelivery({ ...bot, mainThreadId: fromThreadId }, prompt);
    const prepare = () => this.prepareJob(fromThreadId, role, title);
    if (input.requestId !== undefined) {
      if (typeof input.requestId !== 'string') throw new BotValidationError('A job requestId must be a UUID.');
      const job = await submitJob({ threads: this.zcc.sdk.threads, store: this.store, pluginId: this.zcc.pluginId, originId: fromThreadId,
        bot, requestId: input.requestId, title, delivery, prepare, now: this.now() });
      this.changed(bot.id);
      return job;
    }
    const spawned = await this.zcc.sdk.threads.spawn({ ...await prepare(), ...this.wire(delivery) });
    await this.store.addJob({ threadId: spawned.id, botId: bot.id, title, startedAt: this.now() });
    this.changed(bot.id);
    return { threadId: spawned.id };
  }

  private async prepareJob(fromThreadId: string, role: Extract<ThreadRole, { kind: 'main' | 'topic' }>, title: string): Promise<PluginSdkThreadSpawnArgs> {
    const bot = role.bot;
    // A job whose status could not be read counts as running, so a flaky lookup cannot lift the cap.
    const active = (await this.jobs(bot.id)).filter((job) => !job.archived && (ACTIVE_STATUSES.has(job.status) || job.status === 'unknown'));
    if (active.length >= MAX_ACTIVE_JOBS_PER_BOT) {
      throw new BotValidationError(`${bot.name} already has ${active.length} running jobs (max ${MAX_ACTIVE_JOBS_PER_BOT}); wait for one to finish`);
    }
    if (!this.trust.takeDelivery(bot.id, 'jobs')) {
      throw new BotValidationError(`${bot.name} started too many jobs this hour; do the rest in this thread or wait`);
    }
    let metadata: Record<string, string> = { botId: bot.id, botRole: 'job' };
    let options;
    if (role.kind === 'topic') {
      const origin = await this.thread(fromThreadId);
      if (!origin || origin.deletedAt != null || origin.archivedAt != null) throw new BotValidationError('The originating topic is unavailable.');
      options = await topicJobOptions(this.zcc.sdk, origin);
      const snapshot = await this.zcc.sdk.threads.getPluginMetadata({ threadId: fromThreadId });
      const topic = bot.topics?.find(row => row.threadId === fromThreadId);
      if (!topic || !bot.instanceId || snapshot.botInstanceId !== bot.instanceId || snapshot.botId !== bot.id || snapshot.botRole !== 'topic' || snapshot.topicRequestId !== topic.requestId ||
        typeof snapshot.botName !== 'string' || typeof snapshot.personality !== 'string') throw new BotValidationError('The topic’s bot profile is unavailable.');
      metadata = { ...metadata, botInstanceId: bot.instanceId, topicRequestId: topic.requestId, botName: snapshot.botName, personality: snapshot.personality };
    } else {
      options = {
        ...await this.executionTarget(bot), permissionMode: 'full' as const,
        ...(bot.providerId ? { providerId: bot.providerId } : { harness: 'project-default' as const }),
        ...(bot.model ? { model: bot.model } : {})
      };
    }
    return { ...options, title: `${bot.name} · ${title}`, parentThreadId: fromThreadId, visibility: 'hidden', pluginMetadata: metadata };
  }

  private async serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.deliveries.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    this.deliveries.set(key, run);
    try { return await run; }
    finally { if (this.deliveries.get(key) === run) this.deliveries.delete(key); }
  }

  async addRoutine(ref: string, input: RoutineInput, topicThreadId?: string) {
    if (topicThreadId && input.trigger === 'webhook') throw new BotValidationError('Create webhook routines from the bot profile');
    const { id } = await this.requireBot(ref);
    const result = await this.serialize(`routines:${id}`, async () => {
      const execution = topicThreadId && (input.kind ?? 'agent') === 'agent'
        ? await topicJobOptions(this.zcc.sdk, await this.routineOrigin(await this.requireBot(id), topicThreadId)) : undefined;
      return this.store.addRoutine(id, input, topicThreadId, execution);
    });
    this.changed(id);
    return result;
  }

  private async routineThread(bot: Bot, routine: BotRoutine) {
    return routine.topicThreadId ? this.openTopic(bot.id, routine.topicThreadId) : this.openMainThread(bot.id);
  }

  private async routineOrigin(bot: Bot, threadId: string) {
    if (!bot.topics?.some(topic => topic.threadId === threadId)) throw new BotValidationError('Unknown topic for this bot.');
    const origin = await this.thread(threadId);
    if (!origin || origin.deletedAt != null || origin.archivedAt != null) throw new BotValidationError('The routine’s conversation is unavailable.');
    return origin;
  }

  private async editedTopicExecution(bot: Bot, routine: BotRoutine, input: RoutineInput, callerTopic?: string): Promise<TopicExecution | undefined> {
    if (!routine.topicThreadId || (input.kind ?? routine.kind ?? 'agent') !== 'agent') return;
    const existing = routine.topicExecution;
    const disabling = input.enabled === false && Object.entries(input).every(([key, value]) => key === 'enabled' || value === undefined);
    if (disabling || (existing && !callerTopic)) return;
    const origin = await this.routineOrigin(bot, routine.topicThreadId);
    const current = await topicJobOptions(this.zcc.sdk, origin);
    if (!existing) {
      // Pre-snapshot AI schedules have no evidence of a higher original grant.
      if ((routine.kind ?? 'agent') === 'agent' && current.permissionMode !== 'accept-edits') {
        throw new BotValidationError('Re-create this older routine in its topic to authorize the selected permissions.');
      }
      return current;
    }
    // An edit made by a more restricted turn cannot keep a wider permission for its new instructions.
    await scheduledTopicOptions(this.zcc.sdk, origin, existing);
    return TOPIC_PERMISSION_RANK[current.permissionMode] < TOPIC_PERMISSION_RANK[existing.permissionMode]
      ? { ...existing, permissionMode: current.permissionMode }
      : existing;
  }

  private scheduledFor(routine: BotRoutine, minuteMs: number): boolean {
    if (routine.runAt !== undefined) return routine.runAt === minuteMs;
    const minute = new Date(minuteMs);
    return routine.timezone ? zonedCronMatches(routine.cron, minute, routine.timezone) : this.cronMatches(routine.cron, minute);
  }

  async updateRoutine(ref: string, routineRef: string, input: RoutineInput, topicThreadId?: string, sender?: Sender) {
    const { id } = await this.requireBot(ref);
    const { bot, routine } = await this.serialize(`routines:${id}`, async () => {
      const current = await this.requireBot(id);
      const routine = findRoutine(current, routineRef);
      if (topicThreadId && routine.topicThreadId !== topicThreadId) throw new BotValidationError('This topic can only manage its own routines.');
      this.requireWebhookRoutineOwner(routine, sender);
      const execution = await this.editedTopicExecution(current, routine, input, topicThreadId);
      return { bot: await this.store.updateRoutine(id, routine.id, input, routine.topicThreadId, execution), routine };
    });
    this.changed(id);
    const sync = this.webhookEnabledChanged;
    if (sync && routine.trigger === 'webhook' && typeof input.enabled === 'boolean') {
      // Local pause is effective even when Connect cannot be reached.
      void Promise.resolve().then(() => sync(id, routine.id)).catch(() => {
        this.zcc.log.warn(`Could not sync the Connect endpoint for bot ${id}, routine ${routine.id}`);
      });
    }
    return bot;
  }

  async removeRoutine(ref: string, routineRef: string, topicThreadId?: string, sender?: Sender) {
    const { id } = await this.requireBot(ref);
    const { bot, routine } = await this.serialize(`routines:${id}`, async () => {
      const routine = findRoutine(await this.requireBot(id), routineRef);
      this.requireWebhookRoutineOwner(routine, sender);
      return { bot: await this.store.removeRoutine(id, routine.id, topicThreadId), routine };
    });
    this.changed(id);
    await this.revokeWebhook(bot, routine);
    return bot;
  }

  onWebhookRemoved(handler: (bot: Bot, routineId: string) => Promise<void>): void {
    this.webhookRemoved = handler;
  }

  onWebhookEnabledChanged(handler: (botId: string, routineId: string) => Promise<void>): void {
    this.webhookEnabledChanged = handler;
  }

  private async revokeWebhook(bot: Bot, routine: BotRoutine): Promise<void> {
    if (routine.trigger !== 'webhook' || !this.webhookRemoved) return;
    try { await this.webhookRemoved(bot, routine.id); }
    catch { this.zcc.log.warn(`Could not revoke the Connect endpoint for bot ${bot.id}, routine ${routine.id}`); }
  }

  private requireWebhookRoutineOwner(routine: BotRoutine, sender?: Sender): void {
    if (sender?.kind === 'agent' && routine.trigger === 'webhook') {
      throw new BotValidationError('Manage webhook routines in the Bots panel');
    }
  }

  async runRoutine(ref: string, routineRef: string, topicThreadId?: string): Promise<{ threadId: string }> {
    const bot = await this.requireBot(ref);
    const routine = findRoutine(bot, routineRef);
    if (topicThreadId && routine.topicThreadId !== topicThreadId) throw new BotValidationError('This topic can only manage its own routines.');
    if (routine.trigger === 'webhook') throw new BotValidationError('Send a webhook event to run this routine');
    const result = await this.fire(bot.id, routine.id, this.now(), true, undefined, topicThreadId);
    if (!result) throw new BotValidationError(`routine ${routine.name} was removed`);
    return result;
  }

  private async authorizeTopicRoutineRun(bot: Bot, routine: BotRoutine, topicThreadId?: string): Promise<void> {
    if (!topicThreadId) return;
    if (routine.topicThreadId !== topicThreadId) throw new BotValidationError('This topic can only manage its own routines.');
    if (routine.kind && routine.kind !== 'agent') return;
    const origin = await this.routineOrigin(bot, topicThreadId);
    const saved = await scheduledTopicOptions(this.zcc.sdk, origin, routine.topicExecution);
    const current = await topicJobOptions(this.zcc.sdk, origin);
    if (TOPIC_PERMISSION_RANK[current.permissionMode] < TOPIC_PERMISSION_RANK[saved.permissionMode]) {
      throw new BotValidationError('This routine requires higher permissions than the current topic turn.');
    }
  }

  /** Handle a delivery authenticated by the webhook transport. */
  async receiveWebhook(input: WebhookDeliveryInput): Promise<WebhookDeliveryResult> {
    if (typeof input.deliveryId !== 'string' || !WEBHOOK_DELIVERY_ID.test(input.deliveryId)
      || !input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
      throw new BotWebhookError(400, 'webhook_invalid_delivery', 'A webhook delivery requires an ID and a JSON object');
    }
    let eventJson: string;
    try { eventJson = JSON.stringify(input.payload); }
    catch { throw new BotWebhookError(400, 'webhook_invalid_delivery', 'The webhook payload is invalid JSON'); }
    if (Buffer.byteLength(eventJson) > MAX_WEBHOOK_PAYLOAD_BYTES) {
      throw new BotWebhookError(413, 'webhook_payload_too_large', 'Webhook payloads are limited to 16 KiB');
    }
    const digest = createHash('sha256').update(eventJson).digest('hex');
    return this.serialize(`routines:${input.botId}`, async () => {
      const { bot, routine } = await this.webhookRoutine(input);
      const at = this.now();
      const prior = await this.store.webhookReceipt(routine.id, input.deliveryId, at);
      if (prior) {
        if (prior.digest !== digest) throw new BotWebhookError(409, 'webhook_id_conflict', 'This delivery ID was used with different event data');
        if (prior.state === 'dispatching') throw unconfirmedWebhook();
        return { status: 'duplicate', ...(prior.threadId ? { threadId: prior.threadId } : {}) };
      }
      if (!input.test) {
        if (!routine.enabled) throw new BotWebhookError(409, 'webhook_paused', 'This webhook routine is paused');
        if (await this.runningRoutineThread(bot.id, routine.id)) {
          throw new BotWebhookError(409, 'webhook_busy', 'This webhook routine is already running');
        }
      }
      return this.serialize<WebhookDeliveryResult>(bot.id, async () => {
        // Machine and project changes take the bot lock, too. Check the saved
        // binding again before reserving the delivery or starting a thread.
        const current = await this.webhookRoutine(input);
        const target = await this.webhookExecutionTarget(current.bot);
        if (!this.zcc.sdk.threads.postMessage) throw new BotWebhookError(503, 'webhook_offline', 'Update Zana to run webhook routines');
        const receipt: WebhookReceipt = { routineId: routine.id, deliveryId: input.deliveryId, digest, at, state: input.test ? 'test' : 'dispatching' };
        if (!(await this.store.reserveWebhookReceipt(receipt))) {
          throw new BotWebhookError(429, 'webhook_capacity', 'The webhook delivery limit was reached. Try again later.');
        }
        if (input.test) return { status: 'test' };
        const threadId = await this.dispatchWebhookRun(current.bot, current.routine, target, receipt, eventJson);
        return { status: 'accepted', threadId };
      });
    });
  }

  private async webhookRoutine(input: WebhookDeliveryInput): Promise<{ bot: Bot; routine: BotRoutine }> {
    const bot = await this.store.get(input.botId);
    const routine = bot?.routines.find(row => row.id === input.routineId && row.trigger === 'webhook');
    if (!bot || !routine || bot.id !== input.botId || webhookBotInstanceId(bot) !== input.botInstanceId
      || (input.projectId !== undefined && input.projectId !== bot.projectId)
      || (input.hostId !== undefined && input.hostId !== (bot.hostId ?? null))) {
      throw new BotWebhookError(404, 'webhook_not_found', 'The webhook routine or its target has changed');
    }
    return { bot, routine };
  }

  private async webhookExecutionTarget(bot: Bot): Promise<{ projectId: string; hostId?: string }> {
    const project = (await this.zcc.sdk.projects.list()).find(row => row.id === bot.projectId);
    const machine = project?.executionMachines?.find(row => bot.hostId ? row.id === bot.hostId : row.isDefault);
    if (!project || ((bot.hostId || project.local === false) && !machine) || machine?.connected === false) {
      throw new BotWebhookError(503, 'webhook_offline', 'The routine’s project or machine is unavailable');
    }
    return { projectId: bot.projectId, ...(bot.hostId ? { hostId: bot.hostId } : {}) };
  }

  private async dispatchWebhookRun(bot: Bot, routine: BotRoutine, target: { projectId: string; hostId?: string }, receipt: WebhookReceipt, eventJson: string): Promise<string> {
    let threadId: string | undefined;
    try {
      // Register a deferred thread before sending the event. The first turn is
      // already scoped if it finishes or invokes a tool immediately.
      threadId = await this.spawnRoutineRun(bot, routine, receipt.at, target);
      await this.store.markRoutineRun(bot.id, routine.id, receipt.at, 'running', { threadId });
      await this.zcc.sdk.threads.send({ threadId, ...this.wire(webhookRoutineDelivery(routine, eventJson)), mode: 'start' });
      await this.store.acceptWebhookReceipt(receipt, threadId);
      this.changed(bot.id);
      return threadId;
    } catch {
      // A lost response may follow a successful start. Keep the reservation so
      // a retry cannot send the same event to a second agent.
      const error = unconfirmedWebhook();
      const recordFailure = threadId
        ? this.store.finishRoutineRun(bot.id, routine.id, threadId, receipt.at, 'failed', { error: error.message })
        : this.store.markRoutineRun(bot.id, routine.id, receipt.at, 'failed', { error: error.message });
      await recordFailure.catch(() => undefined);
      this.changed(bot.id);
      throw error;
    }
  }

  /** Coalesce overlapping manual and timer requests before doing I/O. */
  private async fire(botId: string, routineId: string, dueAt: number, force = false, at = dueAt, topicThreadId?: string): Promise<{ threadId: string } | null> {
    const key = JSON.stringify([botId, routineId]);
    const current = this.firing.get(key);
    if (current) {
      const result = await current;
      if (!result && force) return this.fire(botId, routineId, dueAt, true, at, topicThreadId);
      if (result && topicThreadId) {
        await this.serialize(`routines:${botId}`, async () => {
          const bot = await this.requireBot(botId);
          await this.authorizeTopicRoutineRun(bot, findRoutine(bot, routineId), topicThreadId);
        });
      }
      return result;
    }
    const run = this.serialize(`routines:${botId}`, () => this.deliverRoutine(botId, routineId, dueAt, at, force, topicThreadId));
    this.firing.set(key, run);
    try { return await run; }
    finally { this.firing.delete(key); }
  }

  private async deliverRoutine(botId: string, routineId: string, dueAt: number, at: number, force: boolean, topicThreadId?: string) {
    const bot = await this.store.get(botId);
    const routine = bot?.routines.find(row => row.id === routineId);
    if (!bot || !routine || routine.trigger === 'webhook') return null;
    await this.authorizeTopicRoutineRun(bot, routine, topicThreadId);
    if (routine.pendingDelivery) return this.postStagedDelivery(botId, routineId, routine.pendingDelivery);
    if (!force && (!routine.enabled || this.alreadyRan(routine, dueAt) || !this.scheduledFor(routine, dueAt))) return null;

    let threadId: string;
    let prices: Record<string, number> | undefined;
    let delivery: DirectRoutineDelivery | undefined;
    const usesModel = !routine.kind || routine.kind === 'agent';
    // Hosts that can post display-only messages run AI routines quietly in a hidden thread.
    const quiet = usesModel && Boolean(this.zcc.sdk.threads.postMessage);
    if (quiet) {
      const running = await this.runningRoutineThread(botId, routineId);
      if (running) return force ? { threadId: running } : null;
    }
    try {
      if (quiet) {
        threadId = await this.serialize(botId, async () => this.spawnRoutineRun(await this.requireBot(botId), routine, at));
      } else if (usesModel) {
        if (routine.topicThreadId) throw new BotValidationError('Update Zana to run an AI routine for this topic.');
        const main = await this.openMainThread(botId, routineDelivery(routine));
        threadId = main.threadId;
      } else {
        const threads = this.zcc.sdk.threads;
        if (!threads.postMessage) throw new Error('Update Zana to run direct routines');
        const result = await runDirectRoutine(routine);
        const destination = await this.routineThread(bot, routine);
        threadId = destination.threadId;
        prices = result.prices;
        if (threads.postMessageOnce) {
          delivery = { requestId: randomUUID(), threadId, at, text: result.text, prices, asset: routine.asset };
          await this.store.stageDirectDelivery(botId, routineId, delivery);
        } else {
          await threads.postMessage({ threadId, text: result.text });
          this.publishRoutinePost(bot, routine, 'routine:' + routine.id + ':' + at, result.text);
        }
      }
    } catch (error) {
      await this.store.markRoutineRun(botId, routineId, at, 'failed', { error: errorMessage(error) });
      this.changed(botId);
      throw error;
    }
    if (delivery) return this.postStagedDelivery(botId, routineId, delivery);
    await this.store.markRoutineRun(botId, routineId, at, quiet ? 'running' : usesModel ? 'sent' : 'posted', { prices, ...(quiet ? { threadId } : {}) });
    this.changed(botId);
    return { threadId };
  }

  private async postStagedDelivery(botId: string, routineId: string, delivery: DirectRoutineDelivery) {
    const threads = this.zcc.sdk.threads;
    if (!threads.postMessageOnce) throw new Error('Update Zana to recover this pending routine delivery');
    const { requestId, threadId, text } = delivery;
    // A lost acknowledgement may follow a committed event. Keep the original
    // key, destination and prices until the host confirms the same message.
    await threads.postMessageOnce({ requestId, threadId, text });
    const bot = await this.store.get(botId);
    const routine = bot?.routines.find(row => row.id === routineId);
    if (bot && routine) this.publishRoutinePost(bot, routine, 'routine:' + routineId + ':' + delivery.at, text);
    await this.store.finishDirectDelivery(botId, routineId, requestId);
    this.changed(botId);
    return { threadId };
  }

  /**
   * One run in flight per routine. A run whose thread already went idle (its
   * idle event was missed, e.g. across a restart) is settled here first.
   */
  private async runningRoutineThread(botId: string, routineId: string): Promise<string | null> {
    const runs = (await this.store.jobs(botId)).filter(job => job.routineId === routineId);
    for (const run of runs) {
      const thread = await this.peek(run.threadId);
      if (thread === 'unknown' || (thread && ACTIVE_STATUSES.has(thread.status))) return run.threadId;
      if (thread && thread.status === 'error') await this.settleRoutineRun(run.threadId, { failed: 'the routine run failed' });
      else if (run.webhook && (!thread || thread.deletedAt != null || thread.archivedAt != null)) {
        await this.settleRoutineRun(run.threadId, { failed: 'The webhook run’s thread is unavailable.' });
      } else if (run.webhook && !(await this.webhookTurnCompleted(run.threadId))) {
        // The host can briefly disconnect after preflight and queue the send
        // on an idle thread. Only a terminal turn or recorded start failure
        // can release that run without dropping an accepted event.
        const routine = this.store.snapshot().find(bot => bot.id === botId)?.routines.find(row => row.id === routineId);
        if (!routine?.runs?.some(row => row.threadId === run.threadId && row.status === 'failed')) return run.threadId;
        await this.settleRoutineRun(run.threadId, { failed: unconfirmedWebhook().message });
      } else await this.settleRoutineRun(run.threadId, {});
      if (this.store.jobsSnapshot().some(row => row.threadId === run.threadId)) return run.threadId;
    }
    return null;
  }

  private async webhookTurnCompleted(threadId: string): Promise<boolean> {
    const events = await this.zcc.sdk.threads.events.list({ threadId, types: ['turn/completed', 'turn.completed'], limit: 20 }).catch(() => []);
    return events.length > 0;
  }

  /** Hidden and unparented, so the host does not wake the main thread with the run's output. */
  private async spawnRoutineRun(bot: Bot, routine: BotRoutine, at: number, target?: { projectId: string; hostId?: string }): Promise<string> {
    const webhook = routine.trigger === 'webhook';
    const execution = routine.topicThreadId
      ? await scheduledTopicOptions(this.zcc.sdk, await this.routineOrigin(bot, routine.topicThreadId), routine.topicExecution) : {
      ...(target ?? await this.executionTarget(bot)),
      permissionMode: webhook ? 'accept-edits' as const : 'full' as const,
      ...(bot.providerId ? { providerId: bot.providerId } : { harness: 'project-default' as const }),
      ...(bot.model ? { model: bot.model } : {})
    };
    const spawned = await this.zcc.sdk.threads.spawn({
      ...execution,
      ...(webhook ? { deferFirstTurn: true } : this.wire(routineRunDelivery(routine))),
      title: `${bot.name} · ${routine.name}`,
      visibility: 'hidden',
      pluginMetadata: { botId: bot.id, botRole: webhook ? 'webhook' : 'routine', routineId: routine.id, ...(webhook ? { botInstanceId: webhookBotInstanceId(bot) } : {}) }
    });
    await this.store.addJob({ threadId: spawned.id, botId: bot.id, title: routine.name, startedAt: this.now(), routineId: routine.id, runAt: at, ...(webhook ? { webhook: true } : {}) });
    return spawned.id;
  }

  /** Deliver once across duplicate idle events and restarts, including a disabled one-time schedule. */
  async settleRoutineRun(threadId: string, outcome: { text?: string | null; failed?: string | null }): Promise<void> {
    await this.serialize(`settle-routine:${threadId}`, async () => {
      const run = this.store.jobsSnapshot().find(job => job.threadId === threadId);
      if (!run?.routineId) return;
      const bot = await this.store.get(run.botId);
      const routine = bot?.routines.find(row => row.id === run.routineId);
      const settled = routine?.runs?.some(row => row.threadId === threadId && row.status !== 'running');
      if (bot && routine && !settled) {
        const at = run.runAt ?? run.startedAt;
        try {
          if (outcome.failed !== undefined && !run.pendingResult) {
            await this.store.finishRoutineRun(bot.id, routine.id, threadId, at, 'failed', { error: outcome.failed || 'the routine run failed' });
          } else {
            await this.finishRoutineAnswer(bot, routine, run, at, outcome.text);
          }
        } catch (error) {
          this.zcc.log.warn(`routine run ${threadId} could not be settled: ${errorMessage(error)}`);
          if (run.pendingResult || (this.zcc.sdk.threads.postMessageOnce && !(error instanceof BotValidationError))) return;
          await this.store.finishRoutineRun(bot.id, routine.id, threadId, at, 'failed', { error: errorMessage(error) });
        }
      }
      await this.store.removeJob(threadId);
      await this.zcc.sdk.threads.archive({ threadId }).catch(() => undefined);
      this.changed(run.botId);
    });
  }

  private async finishRoutineAnswer(bot: Bot, routine: BotRoutine, run: BotJob, at: number, answer?: string | null) {
    const threads = this.zcc.sdk.threads;
    let delivery = run.pendingResult;
    if (!delivery) {
      const result = (answer ?? (await threads.output?.({ threadId: run.threadId }))?.output ?? '').trim();
      if (isNoChange(result)) {
        await this.store.finishRoutineRun(bot.id, routine.id, run.threadId, at, 'quiet');
        return;
      }
      const destination = await this.routineThread(bot, routine);
      const message = `**${routine.name}**\n${result}`;
      delivery = { requestId: randomUUID(), threadId: destination.threadId,
        text: message.length > 8000 ? message.slice(0, 7999) + '…' : message, result: result.slice(0, MAX_ROUTINE_RESULT_LENGTH) };
      if (threads.postMessageOnce) await this.store.stageRoutineResult(run.threadId, delivery);
    }
    const { text, requestId, threadId, result } = delivery;
    if (threads.postMessageOnce) {
      await threads.postMessageOnce({ threadId, text, requestId });
    } else {
      if (run.pendingResult) throw new Error('Update Zana to recover this routine result.');
      // Older hosts cannot reconcile a lost acknowledgement. Preserve their at-most-once attempt.
      await this.store.removeJob(run.threadId);
      await threads.postMessage!({ threadId, text });
    }
    this.publishRoutinePost(bot, routine, 'routine:' + run.threadId, result);
    await this.store.finishRoutineRun(bot.id, routine.id, run.threadId, at, 'posted', { result });
  }

  private alreadyRan(routine: BotRoutine, at: number): boolean {
    if (routine.lastRunAt === undefined) return false;
    if (routine.runAt !== undefined || routine.timezone) return routine.lastRunAt >= at;
    return routine.lastRunAt >= at || minuteKey(routine.lastRunAt) === minuteKey(at);
  }

  /**
   * Minute tick. The host drops a tick while the previous one still runs and its
   * interval drifts, so every minute since the last tick (bounded) is checked.
   * Bots run in parallel; one bot's routines run in order.
   */
  async tick(at: number = this.now()): Promise<number> {
    const nowMinute = Math.floor(at / 60_000);
    const stored = Number(await this.kv.get(LAST_TICK_KEY));
    const lastMinute = Number.isFinite(stored) && stored > 0 ? Math.floor(stored / 60_000) : nowMinute - 1;
    const minutes: number[] = [];
    for (let minute = Math.max(lastMinute + 1, nowMinute - TICK_CATCH_UP_MINUTES + 1); minute <= nowMinute; minute += 1) minutes.push(minute);
    if (!stored) await this.kv.set(LAST_TICK_KEY, lastMinute * 60_000);
    const counts = await Promise.all((await this.store.list()).map(async (bot) => {
      let fired = 0;
      const inFlight = await this.store.jobs(bot.id);
      for (const routineId of new Set(inFlight.flatMap(row => row.routineId ? [row.routineId] : []))) {
        await this.runningRoutineThread(bot.id, routineId);
      }
      for (const routine of bot.routines) {
        if (routine.trigger === 'webhook') continue;
        try {
          if (routine.pendingDelivery && await this.fire(bot.id, routine.id, routine.pendingDelivery.at, false, at)) fired += 1;
          if (!routine.enabled) continue;
          // A one-time reminder missed during sleep is delivered on the next tick.
          const due = routine.runAt !== undefined ? (routine.runAt <= at ? routine.runAt : undefined)
            : minutes.map(minute => minute * 60_000).find(ms => this.scheduledFor(routine, ms) && !this.alreadyRan(routine, ms));
          if (due !== undefined && await this.fire(bot.id, routine.id, due, false, at)) fired += 1;
        } catch (error) {
          this.zcc.log.warn(`routine ${bot.name}/${routine.name} failed: ${errorMessage(error)}`);
        }
      }
      return fired;
    }));
    await this.kv.set(LAST_TICK_KEY, at);
    return counts.reduce((sum, count) => sum + count, 0);
  }

  /**
   * The host emits thread.deleted when a thread is archived (archive is its
   * delete), and the row stays. An archived main thread is unarchived on the
   * next message; only a thread the host no longer knows is forgotten.
   */
  async forgetThread(threadId: string): Promise<void> {
    if (await this.thread(threadId)) return;
    const role = this.roleOf(threadId);
    if (role.kind === 'topic') {
      await this.store.forgetTopic(role.bot.id, threadId);
      this.changed(role.bot.id);
      return;
    }
    const channel = this.channels.byThread(threadId);
    if (channel) {
      this.channels.unlink(threadId);
      this.changed(this.botForChannelPost(channel)?.id);
    }
    if (await this.store.removeJob(threadId)) this.changed();
    const bot = this.botForMainThread(threadId);
    if (bot) {
      await this.store.clearMainThread(bot.id, threadId);
      this.changed(bot.id);
    }
  }

  /** The host returns null only for an unknown id; transport errors propagate so callers never mistake them for "gone". */
  private async thread(threadId: string): Promise<PluginSdkThreadSummary | null> {
    return this.zcc.sdk.threads.get({ threadId });
  }

  /** Older hosts drop `source` / `agentContext`: keep the header in the prompt there. */
  private wire(delivery: Delivery): Delivery | { prompt: string } {
    const threads = this.zcc.sdk.threads;
    return threads.messageSources ? delivery : { prompt: `${delivery.agentContext}\n${delivery.prompt}` };
  }

  /** A label for the asking thread; a failed lookup only loses the title. */
  private async titleOf(threadId: string): Promise<string | null> {
    const thread = await this.peek(threadId);
    return thread && thread !== 'unknown' ? thread.title || thread.titleFallback || null : null;
  }

  /** For read-only views: a failed lookup shows as "unknown" rather than failing the whole list. */
  private async peek(threadId: string): Promise<PluginSdkThreadSummary | null | 'unknown'> {
    try {
      return await this.thread(threadId);
    } catch {
      return 'unknown';
    }
  }

  private async defaultProjectId(): Promise<string> {
    const projects = await this.zcc.sdk.projects.list();
    const project = projects.find((row) => row.quickAgent) ?? projects[0];
    if (!project) throw new BotValidationError('no project is registered; add a project or pass projectId');
    return project.id;
  }
}

function unconfirmedWebhook(): BotWebhookError {
  return new BotWebhookError(503, 'webhook_dispatch_unconfirmed', 'Zana could not confirm the webhook run. Check Recent runs.');
}

function memoryKv() {
  const map = new Map<string, unknown>();
  return { get: async (key: string) => map.get(key), set: async (key: string, value: unknown) => void map.set(key, value) };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
