import { countReplies, REPLY_EVENTS, replyTitle } from './src/conversation-feed.js';
import { cronMatches, nextRoutineRun } from './src/cron.js';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { CLI_COMMANDS, runCli } from './src/cli.js';
import { BotValidationError, defaultBotColor } from './src/model.js';
import { BotService, errorMessage } from './src/service.js';
import { projectMachine } from './src/execution-target.js';
import { profileBot } from './src/profile-templates.js';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import { registerVault } from './src/vault/register.js';
import { registerHelper } from './src/helper/register.js';
import { registerProfileMemory } from './src/profile-memory.js';
import { registerBotFiles } from './src/bot-files.js';
import { BotStore } from './src/store.js';
import { registerBotTools, toolsFor } from './src/tools.js';
import { WEBHOOK_ROUTE, WebhookRoutines } from './src/webhooks.js';
import { registerContinuity } from './src/continuity-controller.js';
import { registerAutonomy } from './src/autonomy.js';
import { OwnerCommands } from './src/owner-command.js';
import { ownerAuthority } from './src/owner-authority.js';
import { nativeHistory } from './src/owner-monitor.js';

export { BOTS_CHANGED_CHANNEL } from './src/service.js';

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function ref(args: Record<string, unknown>, field = 'bot'): string {
  const value = typeof args[field] === 'string' ? (args[field] as string).trim() : '';
  if (!value) throw new BotValidationError(`${field} is required`);
  return value;
}

export function registerRpc(zcc: Pick<ZccPluginApi, 'rpc' | 'sdk' | 'pluginId'>, service: BotService, provisionBuiltIns: () => Promise<void>): void {
  zcc.rpc.method('openProfileBot', raw => service.openProfileMainThread(ref(record(raw))));
  zcc.rpc.method('profileDirectory', async () => {
    await provisionBuiltIns();
    return (await service.store.list()).map(profileBot);
  });
  zcc.rpc.method('recordThread', raw => {
    const args = record(raw);
    const send = args.send === undefined ? undefined : record(args.send);
    return service.recordThread(ref(args), args.page as PluginPageContext, send && { prompt: ref(send, 'prompt'), requestId: ref(send, 'requestId') });
  });
  registerBotFiles(zcc, service);
  zcc.rpc.method('list', async raw => {
    const { botId } = record(raw);
    if (typeof botId === 'string' && botId) return service.listViews(botId);
    await provisionBuiltIns();
    return service.listViews();
  });
  zcc.rpc.method('activity', raw => {
    const { projectId } = record(raw);
    if (projectId != null && (typeof projectId !== 'string' || !projectId.trim())) {
      throw new BotValidationError('Invalid project ID');
    }
    return service.activity(projectId ?? null);
  });
  zcc.rpc.method('conversationReply', async raw => {
    const threadId = ref(record(raw), 'threadId');
    const role = service.roleOf(threadId);
    if (role.kind !== 'topic' || !role.bot.mainThreadId) return null;
    const topic = role.bot.topics?.find(row => row.threadId === threadId);
    if (!topic?.root) return null;
    const events = await zcc.sdk.threads.events.list({ threadId, types: REPLY_EVENTS, order: 'desc', limit: 500 });
    return { homeId: role.bot.mainThreadId, projectId: role.bot.projectId, threadId,
      name: role.bot.name, title: replyTitle(topic.root.text), lastAnswerSeq: countReplies(events, zcc.pluginId).lastAnswerSeq,
      ...(topic.root.sourceSeq !== undefined && { sourceSeq: topic.root.sourceSeq }) };
  });
  zcc.rpc.method('threadBot', async raw => {
    const args = record(raw);
    const role = service.roleOf(ref(args, 'threadId'));
    if (role.kind === 'thread') return null;
    if (args.profile === true) return service.view(role.bot);
    const { id, name, color } = role.bot;
    const gmailConnection = role.kind === 'main' && await service.gmailConnection(role.bot, true);
    return { id, name, color: color ?? defaultBotColor(id), ...(role.bot.isPrimaryAssistant && { isPrimaryAssistant: true, ...(role.bot.continuity && { failover: true }) }),
      ...(role.kind === 'main' && { home: true }), ...(gmailConnection && { gmailConnection }),
      // Home starts each post as a new topic, so its composer offers the bot's default harness as the starting pick.
      ...(role.kind === 'main' && role.bot.providerId && { providerId: role.bot.providerId }),
      ...(role.kind === 'main' && role.bot.providerId && role.bot.model && { model: role.bot.model }),
      ...(role.kind === 'topic' && { topicTitle: role.updateText ? replyTitle(role.updateText) : role.title }) };
  });
  zcc.rpc.method('get', async (raw) => {
    const bot = await service.requireBot(ref(record(raw)));
    return service.details(bot);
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
  zcc.rpc.method('conversationFeed', raw => {
    const args = record(raw);
    return service.conversation(ref(args), args.limit);
  });
  zcc.rpc.method('replySource', raw => {
    const args = record(raw);
    return service.replySource(ref(args), ref(args, 'threadId'), args.sourceSeq, args.prepare === true, args.harness);
  });
  zcc.rpc.method('prepareConversationPost', async raw => {
    const args = record(raw);
    return service.prepareConversationPost(ref(args, 'threadId'), args.requestId, args.text, args.imagePaths, args.threaded === true, args.harness);
  });
  zcc.rpc.method('openConversationPost', raw => {
    const args = record(raw);
    return service.openConversationPost(ref(args), args.requestId, args.text, args.noticeSeq, args.notice === true);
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
    const project = projects.find(row => row.id === args.projectId);
    const machine = projectMachine(project, typeof args.hostId === 'string' ? args.hostId : undefined);
    const remote = project?.local === false || machine?.isDefault === false;
    const useDefault = !args.hostId && (!args.projectId || (project && !project.executionMachines && project.local !== false));
    if (providerId && (machine?.connected || useDefault)) {
      try {
        const catalog = await zcc.sdk.providers.models({ providerId, ...(machine ? { hostId: machine.id } : {}) });
        models = catalog.models.map((row) => row.model || row.id);
        modelError = catalog.modelLoadError?.code ?? null;
      } catch (error) {
        modelError = errorMessage(error);
      }
    }
    return {
      projects: projects.map(({ id, name, local, quickAgent, executionMachines }) => ({
        id, name: name || id, local, quickAgent, executionMachines
      })),
      // Without a Home environment the provider list probes the primary machine.
      // Let the selected remote machine check its own registered providers at launch.
      providers: providers.filter(row => remote || row.available).map(row => ({ id: row.id, name: row.displayName ?? row.id })),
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
    return Object.fromEntries(bot.routines.filter(r => r.enabled).map(r => [r.id, r.runAt ?? nextRoutineRun(r.cron, now, r.timezone)]));
  });
  zcc.rpc.method('jobs', async (raw) => service.jobs((await service.requireBot(ref(record(raw)))).id));
}

export default async function plugin(zcc: ZccPluginApi): Promise<void> {
  const store = new BotStore(zcc.storage.kv);
  const service = new BotService(zcc, store, cronMatches, () => Date.now(), zcc.storage.kv);
  await store.warm();
  const history = nativeHistory(zcc, store);
  const autonomy = ownerAuthority ? undefined : registerAutonomy(zcc, service, history);
  if (ownerAuthority) {
    const owner = new OwnerCommands(zcc, service, history, ownerAuthority);
    zcc.rpc.method('ownerCommand', input => owner.receive(input));
  }

  const provisionHelper = await registerHelper(zcc, service);
  const provisionBuiltIns = async () => {
    if (ownerAuthority) return;
    await provisionHelper();
    const created = await store.provisionPrimaryAssistant(async () => {
      const projects = await zcc.sdk.projects.list();
      return projects.find(row => row.quickAgent)?.id;
    }).catch((error: unknown) => zcc.log.warn(`could not provision Zana: ${errorMessage(error)}`));
    if (created) service.changed(created);
  };
  await provisionBuiltIns();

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
  registerRpc(zcc, service, provisionBuiltIns);
  const webhooks = new WebhookRoutines(zcc, service);
  registerContinuity(zcc, service, history, bot => webhooks.hasPending(bot));
  zcc.http.route('POST', WEBHOOK_ROUTE, request => webhooks.receive(request));
  zcc.rpc.method('listWebhooks', raw => webhooks.list(ref(record(raw))));
  zcc.rpc.method('addWebhook', raw => {
    const args = record(raw);
    return webhooks.add(ref(args), record(args.routine));
  });
  zcc.rpc.method('changeWebhook', raw => {
    const args = record(raw);
    const action = args.action;
    if (action !== 'pause' && action !== 'resume' && action !== 'rotate' && action !== 'remove') {
      throw new BotValidationError('Choose pause, resume, rotate or remove.');
    }
    return webhooks.change(ref(args), ref(args, 'id'), action);
  });
  zcc.background.service('webhook-delivery', () => webhooks.start());
  zcc.background.schedule('webhook-recovery', '* * * * *', () => webhooks.kick());

  zcc.cli.register({
    name: 'bots',
    summary: 'Persistent bots: one main thread, a personality, routines and background jobs',
    commands: CLI_COMMANDS,
    run: (argv, ctx) => runCli(service, argv, ctx, webhooks)
  });

  zcc.background.schedule('routines', '* * * * *', async () => {
    try {
      await service.tick();
    } catch (error) {
      zcc.log.warn(`routine tick failed: ${errorMessage(error)}`);
    }
  });
  // A slow or unreachable remote service must never hold the local minute timer.
  if (autonomy) zcc.background.schedule('owner-sync', '* * * * *', () => autonomy.refresh());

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
      if (role.kind === 'routine' && name !== 'thread.active') {
        await service.settleRoutineRun(event.threadId, name === 'thread.failed'
          ? { failed: event.error ?? null }
          : { text: event.lastAssistantText ?? null });
      }
    });
  }
  zcc.events.on('thread.archived', event => {
    const role = service.roleOf(event.threadId);
    if (role.kind !== 'thread') service.changed(role.bot.id);
  });
  zcc.events.on('thread.deleted', async (event) => {
    if (!isBotThread(event.threadId)) return;
    service.changed();
    await service.forgetThread(event.threadId).catch((error: unknown) => {
      zcc.log.warn(`could not check deleted thread ${event.threadId}: ${errorMessage(error)}`);
    });
  });
}
