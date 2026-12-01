import { createHash } from 'node:crypto';
import type { PluginSdkThreadSpawnArgs, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, type Bot, type Delivery } from './model.js';
import type { BotStore } from './store.js';

type Threads = Pick<ZccPluginApi['sdk']['threads'], 'messageSources' | 'getPluginMetadata' | 'updatePluginMetadata' | 'spawn' | 'list' | 'send' | 'events'>;
type Receipt = { botId: string; digest: string; at: number; state: 'reserved' | 'bound' | 'sending' | 'sent'; threadId?: string };
type Input = {
  threads: Threads;
  store: Pick<BotStore, 'addJob'>;
  pluginId: string;
  originId: string;
  bot: Bot;
  requestId: string;
  title: string;
  delivery: Delivery;
  now: number;
  prepare: () => Promise<PluginSdkThreadSpawnArgs>;
};
const prefix = 'jobSubmission_';
const uncertain = () => new BotValidationError('The job’s acceptance is uncertain. Check its thread or retry with the same requestId to reconcile it.');

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** A request for this exact tagged input and its provider acceptance must match. A send intent alone cannot prove delivery. */
async function accepted(threads: Threads, threadId: string, requestId: string) {
  const events = await threads.events.list({ threadId, limit: 500, types: ['client/turn/requested', 'turn/input/accepted'] });
  const requests = new Set<string>();
  for (const row of events) {
    const envelope = object(row.payload);
    const event = object(envelope.event ?? envelope);
    if (row.type === 'client/turn/requested' && typeof event.requestId === 'string' && Array.isArray(event.input) &&
      event.input.some(part => object(part).visibility === 'agent-only' && String(object(part).text).endsWith(`\n[Job request: ${requestId}]`))) {
      requests.add(event.requestId);
    }
    if (row.type === 'turn/input/accepted' && typeof event.clientRequestId === 'string' && requests.has(event.clientRequestId)) return true;
  }
  return false;
}

export async function submitJob(input: Input): Promise<{ threadId: string }> {
  const { threads, originId, bot, requestId, title, delivery } = input;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) throw new BotValidationError('A job requestId must be a UUID.');
  if (!threads.messageSources) throw new BotValidationError('Update Zana to use durable background jobs.');
  const key = prefix + requestId;
  const digest = createHash('sha256').update(JSON.stringify([title, delivery.prompt])).digest('hex');
  const metadata = await threads.getPluginMetadata({ threadId: originId });
  let receipt = metadata[key] as Receipt | undefined;
  const save = async (value: Receipt) => {
    await threads.updatePluginMetadata({ threadId: originId, set: { [key]: value } });
    receipt = value;
  };
  if (receipt && (receipt.botId !== bot.id || receipt.digest !== digest)) throw new BotValidationError('This job requestId already names a different assignment.');
  if (receipt?.state === 'sent' && receipt.threadId) return { threadId: receipt.threadId };
  if (receipt?.state === 'sending' && receipt.threadId) {
    const { threadId } = receipt;
    if (!await accepted(threads, threadId, requestId)) throw uncertain();
    await save({ ...receipt, state: 'sent' });
    return { threadId };
  }

  let childId = receipt?.threadId;
  const startedAt = receipt?.at ?? input.now;
  if (!receipt) {
    if (Object.keys(metadata).filter(name => name.startsWith(prefix)).length >= 200) throw new BotValidationError('Start another bot topic to keep more assignments.');
    const spawn = await input.prepare();
    await save({ botId: bot.id, digest, at: startedAt, state: 'reserved' });
    const child = await threads.spawn({ ...spawn, deferFirstTurn: true,
      pluginMetadata: { ...spawn.pluginMetadata, jobRequestId: requestId, jobDigest: digest } });
    childId = child.id;
  } else if (receipt.state === 'reserved') {
    const candidates = await threads.list({ originPluginId: input.pluginId, includeHidden: true, limit: 100 });
    for (const child of candidates.filter(row => row.parentThreadId === originId)) {
      const saved = await threads.getPluginMetadata({ threadId: child.id });
      if (saved.botRole === 'job' && saved.botId === bot.id && saved.jobRequestId === requestId && saved.jobDigest === digest) {
        childId = child.id;
        break;
      }
    }
  } else if (receipt.state !== 'bound') throw uncertain();
  if (!childId) throw uncertain();

  const bound = { botId: bot.id, digest, at: startedAt, threadId: childId };
  if (receipt?.state !== 'bound') await save({ ...bound, state: 'bound' });
  // Both the originating receipt and the job role are durable before the child can run tools.
  await input.store.addJob({ threadId: childId, botId: bot.id, title, startedAt });
  await save({ ...bound, state: 'sending' });
  await threads.send({ threadId: childId, ...delivery, agentContext: `${delivery.agentContext}\n[Job request: ${requestId}]`, mode: 'start' });
  await save({ ...bound, state: 'sent' });
  return { threadId: childId };
}
