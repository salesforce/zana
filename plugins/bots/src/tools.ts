import { toolInstructions } from './instructions.js';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, ROUTINE_KINDS, type Bot, type BotRoutine } from './model.js';
import { isBackground, type Approver, type BotService, type SessionRole } from './service.js';

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

function str(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new BotValidationError(`${field} is required`);
  return text;
}

// Routine lists can be read from unrelated conversations. Keep Gmail identifiers and summaries private.
export function routineInfo(row: BotRoutine): BotRoutine {
  if (!row.gmail) return row;
  const { gmail, lastResult, findings, ...info } = row;
  return info;
}

export function botSummary(bot: Bot) {
  return {
    id: bot.id,
    name: bot.name,
    color: bot.color ?? null,
    personality: bot.personality.slice(0, 280),
    mainThreadId: bot.mainThreadId ?? null,
    routines: bot.routines.map(({ id, name, cron, runAt, timezone, enabled, kind = 'agent' }) => ({
      id, name, cron, ...(runAt !== undefined && { runAt }), ...(timezone && { timezone }), enabled, kind
    }))
  };
}

/** What an agent sees of a bot: no thread ids, so it cannot address bot threads directly. */
export function agentBotSummary(bot: Bot) {
  const { mainThreadId: _hidden, ...rest } = botSummary({ ...bot, routines: bot.routines.filter(row => !row.topicThreadId) });
  return { ...rest, hasMainThread: bot.mainThreadId !== undefined };
}

/** Bot management and messaging tools. Vault tools are registered separately. */
export const BOT_TOOL_NAMES = ['bot_list', 'bot_send', 'bot_post_update', 'bot_reply', 'bot_job_start', 'bot_job_status', 'bot_routines', 'bot_create'] as const;

/**
 * Tools offered per thread role (the service enforces the same rules again).
 * Jobs only read; replies and jobs are for a bot's own main thread.
 */
export function toolsFor(role: SessionRole): string[] {
  if (role.kind === 'record') return [];
  if ((role.kind === 'main' || role.kind === 'topic') && role.bot.isHelper) return ['bot_list', 'bot_search_zana_guides'];
  const mail = (role.kind === 'main' || role.kind === 'topic') && role.bot.routines.some(r => r.gmail)
    ? ['bot_dismiss_gmail_followup'] : [];
  if (role.kind === 'main') {
    return [...BOT_TOOL_NAMES, 'bot_vault_list', ...mail];
  }
  if (role.kind === 'topic') return ['bot_list', 'bot_send', 'bot_job_start', 'bot_job_status', 'bot_routines', 'bot_vault_list', ...mail];
  if (role.kind === 'job') return ['bot_list'];
  if (role.kind === 'routine') return role.gmail ? [] : ['bot_list', 'bot_vault_list'];
  return ['bot_list', 'bot_send', 'bot_routines', 'bot_create'];
}

/** Human approval through the host's sheet, consumed in the same invocation. */
export function hostApprover(zcc: Pick<ZccPluginApi, 'ui'>): Approver {
  return async ({ bot, summary }) => {
    const binding = {
      action: 'bots.manage',
      target: bot.id,
      targetLabel: bot.name.slice(0, 200),
      subject: 'Change a full-permission bot'
    };
    const result = await zcc.ui.requestToolApproval({
      binding,
      title: `Allow this thread to change ${bot.name}?`,
      summary: `${summary} Approval lasts 8 hours for this thread.`.slice(0, 600),
      confirmLabel: 'Allow',
      tone: 'danger'
    });
    if (!result.approved) return false;
    return zcc.ui.consumeApproval({ token: result.token, binding });
  };
}

export function registerBotTools(zcc: Pick<ZccPluginApi, 'agents' | 'ui'>, service: BotService): void {
  const approve = hostApprover(zcc);

  zcc.agents.registerTool({
    name: 'bot_dismiss_gmail_followup',
    description: 'Cancel the automatic follow-up for one Gmail conversation at the user’s request. No mailbox changes.',
    parameters: { type: 'object', properties: { gmailThreadId: { type: 'string' } }, required: ['gmailThreadId'], additionalProperties: false },
    execute: async (input, ctx) => {
      const role = service.roleOf(ctx.threadId);
      if ((role.kind !== 'main' && role.kind !== 'topic') || !role.bot.isPrimaryAssistant) {
        throw new BotValidationError('Dismiss Gmail reminders in Zana’s conversation.');
      }
      return { dismissed: await service.store.dismissGmailFollowup(role.bot.id, str(record(input).gmailThreadId, 'gmailThreadId')) };
    }
  });

  zcc.agents.registerTool({
    name: 'bot_list',
    description: toolInstructions.bot_list,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    presentation: { label: { pending: 'Listing bots', completed: 'Listed bots' }, icon: { glyph: 'Bot' } },
    execute: async () => (await service.store.list()).map(agentBotSummary)
  });

  zcc.agents.registerTool({
    name: 'bot_send',
    description: toolInstructions.bot_send,
    parameters: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Bot id or name.' },
        message: { type: 'string', description: 'The message or task for the bot.' }
      },
      required: ['bot', 'message'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Messaging bot', completed: 'Messaged bot' }, icon: { glyph: 'Send' } },
    execute: async (input, ctx) => {
      const args = record(input);
      const result = await service.send(str(args.bot, 'bot'), str(args.message, 'message'), { kind: 'agent', threadId: ctx.threadId });
      return { bot: result.bot.name, threadId: result.threadId, createdMainThread: result.created };
    }
  });

  zcc.agents.registerTool({
    name: 'bot_post_update',
    description: 'Publish a separate top-level message to your own bot conversation for independent news. Answer existing requests in their original thread. Reuse the same delivery key when retrying.',
    parameters: { type: 'object', properties: { message: { type: 'string' }, deliveryKey: { type: 'string' } },
      required: ['message', 'deliveryKey'], additionalProperties: false },
    presentation: { label: { pending: 'Posting bot update', completed: 'Posted bot update' }, icon: { glyph: 'Send' } },
    execute: (input, ctx) => {
      const args = record(input);
      return service.postIndependentUpdate(ctx.threadId, args.message, str(args.deliveryKey, 'deliveryKey'));
    }
  });

  zcc.agents.registerTool({
    name: 'bot_reply',
    description: toolInstructions.bot_reply,
    parameters: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'The thread to answer.' },
        message: { type: 'string', description: 'Your answer.' }
      },
      required: ['threadId', 'message'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Replying', completed: 'Replied' }, icon: { glyph: 'Reply' } },
    execute: async (input, ctx) => {
      const args = record(input);
      const result = await service.reply(ctx.threadId, str(args.threadId, 'threadId'), str(args.message, 'message'));
      return { ...result, delivered: true, note: 'Delivered. Do not repeat it here; at most one line.' };
    }
  });

  zcc.agents.registerTool({
    name: 'bot_job_start',
    description: toolInstructions.bot_job_start,
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Complete, self-contained instructions for the job.' },
        title: { type: 'string', description: 'Short label for the job.' },
        requestId: { type: 'string', format: 'uuid', description: 'Provide a new UUID for each assignment. Reuse it with the identical prompt and title if the outcome is uncertain.' }
      },
      required: ['prompt'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Starting background job', completed: 'Started background job' }, icon: { glyph: 'Layers' } },
    execute: async (input, ctx) => service.startJob(ctx.threadId, record(input))
  });

  zcc.agents.registerTool({
    name: 'bot_job_status',
    description: toolInstructions.bot_job_status,
    parameters: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Child thread ID returned by bot_job_start in this conversation.' },
        expectedFiles: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 512 }, description: 'Optional exact relative paths expected in the job’s thread storage.' }
      },
      required: ['threadId'], additionalProperties: false
    },
    presentation: { label: { pending: 'Checking background job', completed: 'Checked background job' }, icon: { glyph: 'Layers' } },
    execute: (input, ctx) => {
      const args = record(input);
      return service.jobStatus(ctx.threadId, str(args.threadId, 'threadId'), args.expectedFiles);
    }
  });

  zcc.agents.registerTool({
    name: 'bot_routines',
    description: toolInstructions.bot_routines,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'remove', 'run'] },
        bot: { type: 'string', description: 'Bot id or name; optional from a bot main thread.' },
        routine: { type: 'string', description: 'Routine id or name (update/remove/run).' },
        name: { type: 'string' },
        cron: { type: 'string' },
        runAt: { type: 'string', description: 'One-time RFC 3339 date and time with offset. Use instead of cron.' },
        timezone: { type: 'string', description: 'IANA time zone for recurring schedules, e.g. Europe/Zurich.' },
        kind: { type: 'string', enum: Object.keys(ROUTINE_KINDS) },
        asset: { type: 'string', description: 'Base symbol for price checks, e.g. BTC.' },
        currencies: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4, description: 'Quote currencies, e.g. ["USD", "CHF"].' },
        prompt: { type: 'string' },
        enabled: { type: 'boolean' }
      },
      required: ['action'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Updating routines', completed: 'Updated routines' }, icon: { glyph: 'CalendarClock' } },
    execute: async (input, ctx) => {
      const args = record(input);
      const ref = typeof args.bot === 'string' && args.bot.trim() ? args.bot.trim() : undefined;
      if (!['list', 'add', 'update', 'remove', 'run'].includes(String(args.action))) {
        throw new BotValidationError('action must be list, add, update, remove or run');
      }
      const from = { kind: 'agent' as const, threadId: ctx.threadId, approve };
      const topicThreadId = service.roleOf(ctx.threadId).kind === 'topic' ? ctx.threadId : undefined;
      const routineId = ['remove', 'run', 'update'].includes(String(args.action)) ? str(args.routine, 'routine') : undefined;
      const bot = await service.routineTarget(from, ref, args.action !== 'list', routineId);
      const fields = { name: args.name, cron: args.cron, runAt: args.runAt, timezone: args.timezone, prompt: args.prompt, enabled: args.enabled, kind: args.kind, asset: args.asset, currencies: args.currencies };
      switch (args.action) {
        case 'list':
          return bot.routines.map(routineInfo);
        case 'add':
          return (await service.addRoutine(bot.id, fields, topicThreadId)).routine;
        case 'update':
          await service.updateRoutine(bot.id, routineId!, fields, topicThreadId);
          return (await service.routineTarget(from, ref, false)).routines.map(routineInfo);
        case 'remove':
          await service.removeRoutine(bot.id, routineId!, topicThreadId);
          return (await service.routineTarget(from, ref, false)).routines.map(routineInfo);
        default:
          return service.runRoutine(bot.id, routineId!, topicThreadId);
      }
    }
  });

  zcc.agents.registerTool({
    name: 'bot_create',
    description: toolInstructions.bot_create,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        personality: { type: 'string', description: 'Role, tone, responsibilities and boundaries.' }
      },
      required: ['name'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Creating bot', completed: 'Created bot' }, icon: { glyph: 'Bot' } },
    execute: async (input, ctx) => {
      const args = record(input);
      const role = service.roleOf(ctx.threadId);
      if (isBackground(role)) throw new BotValidationError('background jobs cannot create bots');
      if (role.kind === 'topic') throw new BotValidationError('Create bots from the Bots panel.');
      return agentBotSummary(await service.create({ name: args.name, personality: args.personality, projectId: ctx.projectId }));
    }
  });
}
