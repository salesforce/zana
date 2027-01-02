import type { PluginSdkThreadSummary, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, type Bot, type BotTopic, type TopicExecution } from './model.js';
import type { BotStore } from './store.js';
import { connectedTarget, projectMachine, runsOnServer, topicTarget } from './execution-target.js';

type Sdk = ZccPluginApi['sdk'];
export type TopicItem = Pick<BotTopic, 'title' | 'createdAt'> & { threadId: string };
/** Harness picked in the bot Home composer for one new topic. Absent fields fall back to the bot's settings. */
export interface TopicHarness { providerId?: string; model?: string }

/** The provider and model a new topic spawns with: the composer's pick, else the bot's defaults. */
export function topicSpawnHarness(bot: Pick<Bot, 'providerId' | 'model'>, harness?: TopicHarness) {
  const providerId = harness?.providerId ?? bot.providerId;
  // The bot's saved model belongs to the bot's provider; never send it to a different harness.
  const model = harness?.model ?? (providerId === bot.providerId ? bot.model : undefined);
  return { ...(providerId ? { providerId } : { harness: 'project-default' as const }), ...(model ? { model } : {}) };
}

export function topicTitle(value: unknown): string {
  if (value === undefined) return 'New conversation';
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new BotValidationError('Enter a topic title of 1 to 80 characters on one line.');
  }
  return value.trim();
}

/** Connected plugins have a narrower grant than user-initiated bot conversations. */
export async function localTarget(sdk: Sdk, projectId: string, hostId?: string) {
  const project = (await sdk.projects.list()).find(row => row.id === projectId);
  if (project && project.local === undefined) {
    throw new BotValidationError('Update Zana to verify this Project’s local machine before starting a topic.');
  }
  const machine = projectMachine(project);
  if (!project?.local || !machine || (hostId && machine.id !== hostId)) {
    throw new BotValidationError('Choose a bot with a local Project and local machine to start a topic.');
  }
  return connectedTarget(project, machine.id);
}

/** Rebuild unfinished history entries after a restart, using only this plugin's own native metadata. */
export async function recoverTopics(sdk: Sdk, pluginId: string, store: BotStore, bot: Bot): Promise<Bot> {
  const pending = new Set(bot.topics?.filter(topic => !topic.threadId).map(topic => topic.requestId));
  if (!pending.size || !bot.instanceId) return bot;
  const before = bot.topicSearchBefore;
  const threads = await sdk.threads.list({ originPluginId: pluginId, limit: 100, order: 'desc', before });
  let current = bot;
  for (const thread of threads) {
    if (thread.originPluginId !== pluginId || thread.deletedAt != null || thread.visibility === 'hidden' ||
        (bot.resident && (thread.projectId !== bot.projectId || thread.hostId !== bot.hostId))) continue;
    const metadata = await sdk.threads.getPluginMetadata({ threadId: thread.id });
    const id = metadata.topicRequestId;
    if (metadata.botRole === 'topic' && metadata.botId === bot.id && metadata.botInstanceId === bot.instanceId &&
        typeof id === 'string' && pending.delete(id)) {
      current = await store.bindTopic(bot.id, id, thread.id);
      if (!pending.size) return current;
    }
  }
  // Persist progress once per bounded page. Wrap around when a reservation has
  // no native receipt yet, so a delayed response will eventually be discovered.
  const last = threads.at(-1);
  const next = threads.length === 100 && last?.createdAt !== undefined && last.id !== before?.id
    ? { createdAt: last.createdAt, id: last.id } : undefined;
  if (!next && !before) return current;
  return store.changeInstance(current, row => {
    if (next) row.topicSearchBefore = next;
    else delete row.topicSearchBefore;
  });
}

/** Caller serializes creation with bot edits/deletion and all other creates for this bot. */
export async function createTopic(sdk: Sdk, pluginId: string, store: BotStore, bot: Bot, requestId: unknown, title: string, now: number, root?: BotTopic['root'], deferRoot = false, replyTarget?: { projectId: string; hostId?: string; permissionMode?: 'accept-edits' | 'full'; agentContext?: string }, harness?: TopicHarness) {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) {
    throw new BotValidationError('A topic request ID must be a UUID.');
  }
  const previous = bot.topics?.find(row => row.requestId === requestId);
  if (previous && (previous.title !== title || previous.root?.author !== root?.author || previous.root?.text !== root?.text)) throw new BotValidationError('This request ID already belongs to a different topic.');
  if (previous?.threadId) return { threadId: previous.threadId };
  let threadId: string;
  if (previous) {
    const recovered = await recoverTopics(sdk, pluginId, store, bot);
    const topic = recovered.topics?.find(row => row.requestId === requestId);
    if (!topic?.threadId) throw new BotValidationError('Zana could not confirm creation of this conversation. Check thread history before starting another.');
    return { threadId: topic.threadId };
  } else {
    const target = replyTarget ?? (await runsOnServer(sdk, harness?.providerId ?? bot.providerId)
      ? {projectId:bot.projectId} : await topicTarget(sdk, bot.projectId, bot.hostId));
    const reserved = await store.reserveTopic(bot.id, { title, requestId, createdAt: now, ...(root && { root }) });
    const thread = await sdk.threads.spawn({
      ...target, title, ...(!deferRoot && root?.author === 'user' ? { prompt: root.text } : { deferFirstTurn: true }), visibility: 'visible',
      ...topicSpawnHarness(bot, harness),
      pluginMetadata: { botId: bot.id, botInstanceId: reserved.instanceId!, botRole: 'topic', topicRequestId: requestId, botName: bot.name, personality: bot.personality }
    });
    threadId = thread.id;
  }
  await store.bindTopic(bot.id, requestId, threadId);
  return { threadId };
}

export async function topicJobOptions(sdk: Sdk, origin: PluginSdkThreadSummary): Promise<TopicExecution> {
  const target = !origin.environmentId && await runsOnServer(sdk, origin.providerId)
    ? {projectId:origin.projectId, hostId:origin.hostId} : await topicTarget(sdk, origin.projectId, origin.hostId);
  const events = await sdk.threads.events.list({ threadId: origin.id, types: ['turn/started', 'turn/input/accepted', 'client/turn/requested'], limit: 500, order: 'desc' });
  // A newer queued follow-up can request different permissions. Only use the request that started the executing turn.
  type TurnEvent = { scope?: { turnId?: string }; clientRequestId?: string; requestId?: string; target?: { kind?: string };
    execution?: { permissionMode?: unknown; model?: unknown } };
  const native = events.map(row => ({ type: row.type, data: row.payload as TurnEvent | null }));
  const turnId = native.find(row => row.type === 'turn/started')?.data?.scope?.turnId;
  const accepted = new Set(native.filter(row => turnId && row.type === 'turn/input/accepted' && row.data?.scope?.turnId === turnId)
    .map(row => row.data?.clientRequestId));
  const request = native.find(row => row.type === 'client/turn/requested' && row.data?.requestId && accepted.has(row.data.requestId)
    && (row.data.target?.kind === 'new-turn' || row.data.target?.kind === 'thread-start'));
  const execution = request?.data?.execution;
  const permissionMode = execution?.permissionMode;
  if (permissionMode !== 'auto' && permissionMode !== 'accept-edits' && permissionMode !== 'full') {
    throw new BotValidationError('Run a message in this topic with the desired permissions before starting or scheduling AI work.');
  }
  const model = execution?.model;
  return {
    ...target, providerId: origin.providerId, permissionMode,
    ...(typeof model === 'string' && model !== 'default' && { model }),
    ...(origin.environmentId && { environment: { kind: 'reuse' as const, environmentId: origin.environmentId } })
  } as const;
}

/** A scheduled occurrence must still have its original registered checkout and execution grant. */
export async function scheduledTopicOptions(sdk: Sdk, origin: PluginSdkThreadSummary, saved?: TopicExecution): Promise<TopicExecution> {
  if (!saved || !['accept-edits', 'auto', 'full'].includes(saved.permissionMode)) {
    throw new BotValidationError('This AI routine has no saved execution permissions. Re-create it in its topic with the desired permissions.');
  }
  if (saved.projectId !== origin.projectId || saved.hostId !== origin.hostId || saved.providerId !== origin.providerId ||
      (saved.environment?.environmentId ?? null) !== (origin.environmentId ?? null)) {
    throw new BotValidationError('This AI routine’s authorized execution target has changed. Re-create it in its topic.');
  }
  const target = !origin.environmentId && await runsOnServer(sdk, saved.providerId)
    ? {projectId:saved.projectId, hostId:saved.hostId} : await topicTarget(sdk, saved.projectId, saved.hostId);
  return { ...target, providerId: saved.providerId, permissionMode: saved.permissionMode,
    ...(saved.model && { model: saved.model }), ...(origin.environmentId && { environment: { kind: 'reuse', environmentId: origin.environmentId } }) };
}
