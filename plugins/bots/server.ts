import { cronMatches, nextRoutineRun } from './src/cron.js';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { CLI_COMMANDS, runCli } from './src/cli.js';
import { BotValidationError } from './src/model.js';
import { BotService, errorMessage } from './src/service.js';
import { profileBot } from './src/profile-templates.js';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import { registerVault } from './src/vault/register.js';
import { registerHelper } from './src/helper/register.js';
import { registerProfileMemory } from './src/profile-memory.js';
import { registerBotFiles } from './src/bot-files.js';
import { BotStore } from './src/store.js';
import { BotChannelStore } from './src/channel.js';
import { registerBotTools, toolsFor } from './src/tools.js';
import { BotWebhookEndpoints } from './src/webhook-endpoints.js';

export { BOTS_CHANGED_CHANNEL } from './src/service.js';

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function ref(args: Record<string, unknown>, field = 'bot'): string {
  const value = typeof args[field] === 'string' ? (args[field] as string).trim() : '';
  if (!value) throw new BotValidationError(`${field} is required`);
  return value;
}

export function registerRpc(
  zcc: Pick<ZccPluginApi, 'rpc' | 'sdk'>,
  service: BotService,
  webhooks: BotWebhookEndpoints,
  provisionHelper: () => Promise<void>
): void {
  zcc.rpc.method('openProfileBot', raw => service.openProfileMainThread(ref(record(raw))));
  zcc.rpc.method('profileDirectory', async () => (await service.store.list()).map(profileBot));
  zcc.rpc.method('recordThread', raw => {
    const args = record(raw);
    const send = args.send === undefined ? undefined : record(args.send);
    return service.recordThread(ref(args), args.page as PluginPageContext, send && { prompt: ref(send, 'prompt'), requestId: ref(send, 'requestId') });
  });
  registerBotFiles(zcc, service);
  zcc.rpc.method('list', async () => {
    await provisionHelper();
    return service.listViews();
  });
  zcc.rpc.method('activity', raw => {
    const { projectId } = record(raw);
    if (projectId != null && (typeof projectId !== 'string' || !projectId.trim())) {
      throw new BotValidationError('Invalid project ID');
    }
    return service.activity(projectId ?? null);
  });
  zcc.rpc.method('threadBot', async raw => {
    const args = record(raw);
    const role = service.roleOf(ref(args, 'threadId'));
    if (role.kind === 'thread') return null;
    if (args.profile === true) return service.view(role.bot);
    const { id, name, color } = role.bot;
    return { id, name, color, ...(role.kind === 'topic' && { topicTitle: role.title }) };
  });
  zcc.rpc.method('get', async (raw) => {
    const bot = await service.requireBot(ref(record(raw)));
    return { bot: await service.view(bot), jobs: await service.jobs(bot.id) };
  });
  zcc.rpc.method('create', (raw) => service.create(record(raw)));
  zcc.rpc.method('update', (raw) => {
    const args = record(raw);
    return service.update(ref(args), record(args.patch));
  });
  zcc.rpc.method('remove', async (raw) => {
    const args = record(raw);
    const bot = await service.remove(ref(args), { archiveThreads: args.archiveThreads === true });
    return { id: bot.id };
  });
  zcc.rpc.method('openThread', async raw => {
    const { threadId } = await service.openMainThread(ref(record(raw)));
    return { threadId };
  });
  zcc.rpc.method('topics', raw => service.topics(ref(record(raw))));
  zcc.rpc.method('createTopic', raw => {
    const args = record(raw);
    return service.createTopic(ref(args), args.requestId, args.title);
  });
  zcc.rpc.method('openTopic', raw => {
    const args = record(raw);
    return service.openTopic(ref(args), ref(args, 'threadId'));
  });
  zcc.rpc.method('channel.list', raw => {
    const args = record(raw);
    return service.listChannel(ref(args), args.before === undefined ? undefined : ref(args, 'before'));
  });
  zcc.rpc.method('channel.post', raw => {
    const args = record(raw);
    return service.postInChannel(ref(args), ref(args, 'requestId'), { text: args.text, input: args.input, execution: args.execution });
  });
  zcc.rpc.method('channel.open', raw => {
    const args = record(raw);
    return service.openChannelPost(ref(args), ref(args, 'postId'));
  });
  zcc.rpc.method('send', async (raw) => {
    const args = record(raw);
    const result = await service.send(ref(args), String(args.message ?? ''), { kind: 'user', via: 'Bots panel' });
    return { threadId: result.threadId, created: result.created };
  });
  zcc.rpc.method('addRoutine', async (raw) => {
    const args = record(raw);
    const bot = ref(args);
    const topicId = args.topicThreadId === undefined ? undefined : ref(args, 'topicThreadId');
    return (await service.addRoutine(bot, record(args.routine), topicId)).bot;
  });
  zcc.rpc.method('updateRoutine', (raw) => {
    const args = record(raw);
    return service.updateRoutine(ref(args), ref(args, 'routineId'), record(args.patch));
  });
  zcc.rpc.method('removeRoutine', (raw) => {
    const args = record(raw);
    return service.removeRoutine(ref(args), ref(args, 'routineId'));
  });
  zcc.rpc.method('runRoutine', (raw) => {
    const args = record(raw);
    return service.runRoutine(ref(args), ref(args, 'routineId'));
  });
  zcc.rpc.method('catalog', async (raw) => {
    const args = record(raw);
    const providerId = typeof args.providerId === 'string' ? args.providerId.trim() : '';
    const [projects, providers] = await Promise.all([
      zcc.sdk.projects.list().catch(() => []),
      zcc.sdk.providers.list().catch(() => [])
    ]);
    let models: string[] = [];
    let modelError: string | null = null;
    const machines = projects.find(row => row.id === args.projectId)?.executionMachines;
    const machine = args.hostId ? machines?.find(row => row.id === args.hostId) : machines?.find(row => row.isDefault);
    if (providerId && (!args.hostId || machine)) {
      try {
        const catalog = await zcc.sdk.providers.models({ providerId, ...(machine ? { hostId: machine.id } : {}) });
        models = catalog.models.map((row) => row.model || row.id);
        modelError = catalog.modelLoadError?.code ?? null;
      } catch (error) {
        modelError = errorMessage(error);
      }
    }
    return {
      projects: projects.map((row) => ({ id: row.id, name: row.name || row.id })),
      providers: providers.filter((row) => row.available).map((row) => ({ id: row.id, name: row.displayName ?? row.id })),
      models,
      modelError
    };
  });
  zcc.rpc.method('machines', async (raw) => {
    const { projectId } = record(raw);
    return (await zcc.sdk.projects.list()).find(row => row.id === projectId)?.executionMachines ?? [];
  });
  zcc.rpc.method('nextRuns', async (raw) => {
    const bot = await service.requireBot(ref(record(raw)));
    const now = Date.now();
    return Object.fromEntries(bot.routines.filter(r => r.enabled && r.trigger !== 'webhook').map(r => [r.id, r.runAt ?? nextRoutineRun(r.cron, now, r.timezone)]));
  });
  zcc.rpc.method('jobs', async (raw) => service.jobs((await service.requireBot(ref(record(raw)))).id));
  zcc.rpc.method('desktop.webhookStatus', (raw) => {
    const args = record(raw);
    return webhooks.status(ref(args), ref(args, 'routineId'));
  });
  zcc.rpc.method('desktop.webhookManage', (raw) => {
    const args = record(raw);
    const { action } = args;
    if (action !== 'create' && action !== 'rotate' && action !== 'test') throw new Error('Invalid webhook action.');
    return webhooks.manage(ref(args), ref(args, 'routineId'), action);
  });
}

export default async function plugin(zcc: ZccPluginApi): Promise<void> {
  const store = new BotStore(zcc.storage.kv);
  const service = new BotService(zcc, store, cronMatches, new BotChannelStore(zcc.storage.database()), () => Date.now(), zcc.storage.kv);
  const webhooks = new BotWebhookEndpoints(zcc, service);
  service.onWebhookRemoved((bot, routineId) => webhooks.revoke(bot, routineId));
  service.onWebhookEnabledChanged((botId, routineId) => webhooks.syncEnabled(botId, routineId));
  await store.warm();

  const provisionHelper = await registerHelper(zcc, service);
  await provisionHelper();

  // configure (not contributeInstructions) so the first turn of a freshly
  // spawned bot thread is recognised from its spawn metadata.
  zcc.agents.configure((ctx) => {
    const role = service.roleFor(ctx.threadId, ctx.pluginMetadata ?? {});
    const instructions = service.instructionsFor(role);
    return { tools: toolsFor(role), ...(instructions ? { instructions } : {}) };
  });
  registerBotTools(zcc, service);
  registerVault(zcc, service);
  registerProfileMemory(zcc, service);
  registerRpc(zcc, service, webhooks, provisionHelper);
  zcc.http.route('POST', '/connect', request => webhooks.receive(request.body));

  zcc.cli.register({
    name: 'bots',
    summary: 'Persistent bots: one main thread, a personality, routines and background jobs',
    commands: CLI_COMMANDS,
    run: (argv, ctx) => runCli(service, argv, ctx)
  });

  zcc.background.schedule('routines', '* * * * *', async () => {
    const reconcile = webhooks.reconcile(store.snapshot());
    try {
      await service.tick();
    } catch (error) {
      zcc.log.warn(`routine tick failed: ${errorMessage(error)}`);
    }
    await reconcile;
  });

  registerThreadEvents(zcc, service);
  zcc.log.info('bots ready');
}

function registerThreadEvents(zcc: ZccPluginApi, service: BotService): void {
  const isBotThread = (threadId: string) => service.roleOf(threadId).kind !== 'thread';
  for (const name of ['thread.idle', 'thread.active', 'thread.failed'] as const) {
    zcc.events.on(name, async (event) => {
      const role = service.roleOf(event.threadId);
      if (role.kind === 'thread') return;
      service.changed(role.bot.id);
      // A quiet routine run finished: post its result (or nothing) to the main chat.
      if ((role.kind === 'routine' || role.kind === 'webhook') && name !== 'thread.active') {
        await service.settleRoutineRun(event.threadId, name === 'thread.failed'
          ? { failed: event.error ?? null }
          : { text: event.lastAssistantText ?? null });
      }
    });
  }
  zcc.events.on('thread.archived', event => {
    if (isBotThread(event.threadId)) service.changed();
  });
  zcc.events.on('thread.deleted', async (event) => {
    if (!isBotThread(event.threadId)) return;
    service.changed();
    await service.forgetThread(event.threadId).catch((error: unknown) => {
      zcc.log.warn(`could not check deleted thread ${event.threadId}: ${errorMessage(error)}`);
    });
  });
}
