import { IdleCompaction } from './idle-compaction.js';
import { ProgramCapacity } from './server-program-capacity.js';
import { imageTool, showImage } from './server-transfer.js';
import { transferTool, transfer } from './server-transfer.js';
import { editTool, projectEdit } from './server-edit.js';
import { commandTool, projectCommand } from './server-command.js';
import { delegateTool, delegate, reportChild, isDelegate, childReads } from './server-delegation.js';
import { renameAction, renameThread } from './server-actions.js';
import { acceptServerJobEvent, serverJobEventId } from './server-background-event.js';
import { callSkill, skillTool } from './server-skills.js';
import { projectOverviewTool, callProjectOverview } from './server-project-sdk.js';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ProviderListModelsResultSchema } from '@zana-ai/zcc-contracts/host-rpc';
import {
  SERVER_PLACEMENT_HOST_ID,
  appendConversationThreadEvent,
  applyConversationThreadLifecycleEvent,
  getConversationThread,
  setServerThreadOpenWork,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import {
  createStandaloneBuiltinCompactCommandInput,
  type DynamicTool,
  type PromptInput,
  type ThreadEvent,
} from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { emitPluginThreadStatus } from '../../plugins/thread-events.js';
import { conversationLifecycleEventForHostEvent } from '../threads/conversation-host-event-status.js';
import { publishConversationLifecycleOutcome } from '../threads/conversation-lifecycle-outcome.js';
import { rememberConversationProviderThreadId } from '../threads/conversation-provider-identity.js';
import {
  conversationConfigureContext,
  packConversationSessionTooling,
} from '../threads/conversation-session-tools.js';
import { failActiveConversationTurn } from '../threads/conversation-turn-settlement.js';
import { derivedProviderOptionsForCommand } from '../threads/derived-provider-options.js';
import { invokeHostSessionTool, isHostSessionTool } from '../threads/host-session-tools.js';
import type { ProviderModelCatalogResult } from '../threads/provider-model-catalog-store.js';
import { readLastThreadExecution } from '../threads/thread-last-execution.js';
import { getThreadProvider } from '../threads/thread-provider-catalog.js';
import {
  createServerBridgeClient,
  type ServerBridgeClient,
  type ServerBridgeToolCall,
} from './server-bridge-client.js';
import { serverMachineTools, callServerMachineTool } from './server-machine-tools.js';

type Thread = ConversationThreadRow;
type Execution = { model?: string; reasoningLevel?: string; permissionMode?: string };
type Submission = {
  thread: Thread;
  input: readonly PromptInput[];
  clientRequestId: string;
  execution: Execution;
  initiator?: string;
};
const identity = z.object({ providerThreadId: z.string().min(1), pendingRequestId: z.string().nullish() });
const idleMs = 120000;
const maxSessions = 16;
const managed = new WeakMap<ProductHttpContext, ServerThreads>();

export function serverThreads(ctx: ProductHttpContext): ServerThreads {
  let service = managed.get(ctx);
  if (!service) {
    service = new ServerThreads(ctx);
    managed.set(ctx, service);
  }
  return service;
}
export async function disposeServerProvider(ctx: ProductHttpContext, pluginId?: string) {
  await managed.get(ctx)?.dispose(pluginId);
}

function providerFor(ctx: ProductHttpContext, providerId: string) {
  const provider = getThreadProvider(providerId);
  if (!provider || provider.placement !== 'server' || provider.unavailableReason)
    throw new Error('Server provider unavailable');
  const artifact = ctx.pluginHostArtifacts.get(provider.pluginId);
  if (!artifact) throw new Error('Server provider is disabled or reloading');
  const env: Record<string, string> = {};
  for (const key of provider.allowedServerEnvironment ?? []) {
    if (provider.env?.passthrough.includes(key) && process.env[key]) env[key] = process.env[key]!;
  }
  return {
    providerId,
    pluginId: provider.pluginId,
    generation: artifact.generation,
    env,
    artifactPath: artifact.path,
    artifactDigest: artifact.digest,
    dataDir: ctx.dataDir,
  };
}

async function bridgeSource(
  ctx: ProductHttpContext,
  source: ReturnType<typeof providerFor>,
  context: { kind: 'catalog' } | { kind: 'thread'; threadId: string; projectId: string; model?: string } = {
    kind: 'catalog',
  },
) {
  const owner = getThreadProvider(source.providerId);
  if (!owner?.serverEnvironment) return source;
  try {
    const secrets = await owner.serverEnvironment(context);
    if (
      !secrets ||
      typeof secrets !== 'object' ||
      Array.isArray(secrets) ||
      getThreadProvider(source.providerId) !== owner ||
      providerFor(ctx, source.providerId).generation !== source.generation
    )
      throw new Error();
    for (const key of owner.allowedServerEnvironment ?? []) {
      if (!owner.env?.passthrough.includes(key) || !Object.hasOwn(secrets, key)) continue;
      const value = secrets[key];
      if (value === '') {
        delete source.env[key];
        continue;
      }
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > 16384 ||
        /[\x00-\x1f\x7f]/u.test(value)
      )
        throw new Error();
      source.env[key] = value;
    }
    return source;
  } catch {
    throw new Error('Unable to load the server provider account. Check Model accounts in plugin settings.');
  }
}

async function storageRoot(ctx: ProductHttpContext, id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid conversation identity');
  const root = join(await realpath(ctx.dataDir), 'server-conversations');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new Error('Unsafe conversation storage');
  return join(root, id);
}

function environmentDigest(env: Record<string, string>) {
  return createHash('sha256')
    .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex');
}

interface Session {
  environmentDigest?: string;
  textBudget?: number;
  lastUsage?: {
    last: { inputTokens: number; cachedInputTokens: number };
    modelContextWindow: number | null;
  };
  compacting?: boolean;
  thread: Thread;
  pluginId: string;
  generation: string;
  client?: ServerBridgeClient;
  providerThreadId: string | null;
  active: string | null;
  open: boolean;
  closed: boolean;
  catalog: Map<string, DynamicTool>;
  machines: Set<string>;
  instructions?: string;
  ready: Promise<{ pendingRequestId: string | null }>;
  timer?: ReturnType<typeof setTimeout>;
}

const denied = () => ({
  success: false,
  contentItems: [{ type: 'inputText', text: 'Tool unavailable for this conversation' }],
});
const backgroundReads = new Set(['library_list', 'schedule_list', 'schedule_runs', 'inbox_search']);
const machineBound = new Set([
  'run_in_terminal',
  'share_preview',
  'preview_file',
  'create_local_extension',
  'register_project',
]);

class ServerThreads {
  private readonly capacity = new ProgramCapacity();
  private sessions = new Map<string, Session>();
  private catalogs = new Map<
    string,
    { generation: string; pluginId: string; expires: number; pending: Promise<ProviderModelCatalogResult> }
  >();
  private stopped = false;
  readonly idleCompaction: IdleCompaction;
  constructor(private readonly ctx: ProductHttpContext) {
    this.idleCompaction = new IdleCompaction(ctx, async (id, eligible) => {
      const { compactConversation } = await import('../threads/conversation-compact.js');
      return compactConversation(ctx, id, eligible);
    });
  }

  async models(providerId: string, refresh = false): Promise<ProviderModelCatalogResult> {
    if (this.stopped) throw new Error('Server shutting down');
    const source = providerFor(this.ctx, providerId);
    const found = this.catalogs.get(providerId);
    if (
      found?.generation === source.generation &&
      (found.expires === Infinity || (!refresh && found.expires > Date.now()))
    )
      return found.pending;
    const pending = (async () => {
      const client = await createServerBridgeClient({
        ...(await bridgeSource(this.ctx, source)),
        onEvent: () => {},
        onToolCall: async () => denied(),
      });
      try {
        const result = ProviderListModelsResultSchema.parse(await client.request('model/list', {}));
        if (this.stopped || providerFor(this.ctx, providerId).generation !== source.generation)
          throw new Error('Catalog generation changed');
        return { ...result, modelLoadError: null };
      } finally {
        await client.close();
      }
    })();
    const entry = { generation: source.generation, pluginId: source.pluginId, expires: Infinity, pending };
    this.catalogs.set(providerId, entry);
    try {
      const catalog = await pending;
      entry.expires = Date.now() + 30000;
      return catalog;
    } catch (error) {
      if (this.catalogs.get(providerId) === entry) this.catalogs.delete(providerId);
      throw error;
    }
  }

  private current(s: Session) {
    if (this.stopped || s.closed || this.sessions.get(s.thread.id) !== s)
      throw new Error('Server conversation closed');
    const thread = getConversationThread(this.ctx.db, s.thread.id);
    if (
      !thread ||
      thread.archivedAt ||
      thread.hostId !== SERVER_PLACEMENT_HOST_ID ||
      thread.environmentId !== null ||
      thread.projectId !== s.thread.projectId ||
      thread.providerId !== s.thread.providerId ||
      (thread.providerThreadId && thread.providerThreadId !== s.providerThreadId) ||
      this.ctx.pluginHostArtifacts.get(s.pluginId)?.generation !== s.generation ||
      getThreadProvider(thread.providerId)?.pluginId !== s.pluginId
    )
      throw new Error('Server session changed');
    return thread;
  }

  private idle(s: Session) {
    clearTimeout(s.timer);
    if (s.closed || s.active || s.open) return;
    s.timer = setTimeout(() => {
      void this.release(s).catch(() => undefined);
    }, idleMs);
    s.timer.unref();
  }

  private async tool(s: Session, call: ServerBridgeToolCall, signal: AbortSignal) {
    const thread = this.current(s);
    const job = call.turnId?.startsWith('job:') === true;
    if (
      signal.aborted ||
      thread.id !== call.threadId ||
      s.providerThreadId !== call.providerThreadId ||
      (job ? !s.open : !s.active || call.turnId !== s.active)
    )
      return denied();
    const envelope = /^program\.([a-z][a-z0-9_-]{0,47})\.([a-zA-Z0-9_-]+)$/.exec(call.tool);
    const name = envelope?.[2] ?? call.tool;
    const declared = s.catalog.get(name);
    if (
      !declared ||
      !this.ctx.plugins ||
      (envelope && declared.programNamespace !== envelope[1]) ||
      (job && !envelope && !backgroundReads.has(name)) ||
      ((job || envelope) &&
        ['projectId', 'threadId', 'allProjects'].some((key) => Object.hasOwn(call.arguments, key)))
    )
      return denied();
    const policy = await this.ctx.plugins.decideToolPolicy({
      invocationId: randomUUID(),
      threadId: thread.id,
      surface: 'modern',
      projectId: thread.projectId,
      providerId: thread.providerId,
      toolName: name,
      input: call.arguments,
    });
    if (policy.action === 'deny' || signal.aborted || (job ? !s.open : call.turnId !== s.active))
      return denied();
    this.current(s);
    const scope = { threadId: thread.id, projectId: thread.projectId };
    if (name === imageTool.name) {
      if (job) return denied();
      return showImage(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === transferTool.name) {
      if (envelope || job) return denied();
      return transfer(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === editTool.name) {
      if (envelope || job) return denied();
      return projectEdit(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === commandTool.name) {
      if (envelope || job) return denied();
      return projectCommand(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === delegateTool.name) {
      if (envelope || job) return denied();
      return delegate(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === renameAction.name) {
      if (envelope || job) return denied();
      return renameThread(
        {
          ctx: this.ctx,
          thread,
          signal,
          pluginId: s.pluginId,
          current: () => !s.closed && s.active === call.turnId && this.sessions.get(thread.id) === s,
        },
        call.arguments,
      );
    }
    if (name === skillTool.name) return callSkill(this.ctx, thread, call.arguments, signal);
    if (name === projectOverviewTool.name)
      return callProjectOverview(this.ctx, thread, call.arguments, signal);
    if (name === 'project_file_read') {
      const requested = z
        .object({ range: z.object({ maxBytes: z.int().min(4).max(32768).optional() }).optional() })
        .safeParse(call.arguments);
      const bytes = requested.success ? (requested.data.range?.maxBytes ?? 32768) : 32768;
      if ((s.textBudget ?? 0) < bytes) return denied();
      s.textBudget = (s.textBudget ?? 0) - bytes;
    }
    if (s.machines.has(name))
      return callServerMachineTool(
        this.ctx,
        thread,
        name,
        call.arguments,
        signal,
        this.allowProjectText(s),
      );
    if (isHostSessionTool(name))
      return invokeHostSessionTool(this.ctx, { ...scope, name, input: call.arguments });
    return this.ctx.plugins.invokeAgentTool({
      binding: { tool: declared, configuration: conversationConfigureContext(this.ctx, scope) },
      name,
      input: call.arguments,
      ...(envelope
        ? {
            program: {
              namespace: envelope[1]!,
              configuration: conversationConfigureContext(this.ctx, scope),
            },
          }
        : {}),
      ctx: { ...scope, signal, desktopPresentation: false },
    });
  }

  private event(s: Session, event: ThreadEvent) {
    if (s.closed) return false;
    const thread = this.current(s);
    if (
      event.threadId !== thread.id ||
      ('providerThreadId' in event &&
        event.providerThreadId &&
        event.providerThreadId !== s.providerThreadId)
    )
      throw new Error('Unexpected thread event');
    const type = event.type;
    if (type === 'turn/diff/updated') return;
    const kind = type === 'turn/completed' ? ('turn.completed' as const) : ('thread.event' as const);
    const lifecycle = conversationLifecycleEventForHostEvent({
      kind,
      payload: event,
      threadStatus: thread.status,
    });
    const committed = this.ctx.db.sqlite.transaction(() => {
      if (!acceptServerJobEvent(this.ctx.db, event)) return null;
      const stored = appendConversationThreadEvent(this.ctx.db, {
        id: serverJobEventId(event),
        threadId: thread.id,
        type,
        payload: event,
      });
      const outcome = lifecycle
        ? applyConversationThreadLifecycleEvent(this.ctx.db, { threadId: thread.id, event: lifecycle })
        : null;
      return { stored, outcome };
    })();
    if (!committed) return;
    const { stored, outcome } = committed;
    if (type === 'turn/started' && event.scope.kind === 'turn') {
      s.active = event.scope.turnId;
      s.textBudget = 2 * 1024 * 1024 + 32768;
    }
    if (type === 'thread/tokenUsage/updated') s.lastUsage = event.tokenUsage;
    if (type === 'item/started' && event.item.type === 'contextCompaction') s.compacting = true;
    if (type === 'turn/completed') {
      if (
        event.status === 'completed' &&
        s.lastUsage &&
        !s.compacting &&
        thread.visibility === 'visible' &&
        !isDelegate(this.ctx, thread.id)
      ) {
        this.idleCompaction.observe(
          thread,
          s.lastUsage,
          stored.sequence,
          readLastThreadExecution(this.ctx, thread.id).model ?? undefined,
        );
      }
      s.lastUsage = undefined;
      s.compacting = false;
      s.active = null;
      reportChild(this.ctx, thread, s.pluginId, event.status);
    }
    this.ctx.hub.emit('threads:event', {
      threadId: thread.id,
      sequence: stored.sequence,
      kind,
      type,
      payload: stored.payload,
    });
    if (lifecycle && outcome) {
      publishConversationLifecycleOutcome(this.ctx, { threadId: thread.id, event: lifecycle }, outcome);
      if (outcome.applied) emitPluginThreadStatus(this.ctx, outcome.thread);
    }
    this.idle(s);
  }

  private async options(s: Session, execution: Execution) {
    const thread = this.current(s);
    const last = readLastThreadExecution(this.ctx, thread.id);
    const model = execution.model ?? last.model ?? undefined;
    const reasoningLevel = execution.reasoningLevel ?? last.reasoningLevel ?? undefined;
    const permissionMode = execution.permissionMode ?? last.permissionMode ?? 'accept-edits';
    const policy =
      permissionMode === 'full'
        ? { permissionScope: 'full', approvalReviewer: null, permissionEscalation: null }
        : {
            permissionScope: 'workspace',
            approvalReviewer: permissionMode === 'auto' ? 'automatic' : 'user',
            permissionEscalation: 'ask',
          };
    const providerOptions = await derivedProviderOptionsForCommand({
      threadId: thread.id,
      providerId: thread.providerId,
      projectId: thread.projectId,
      model,
      permissionMode,
      plugins: this.ctx.plugins,
    });
    const root = await storageRoot(this.ctx, thread.id);
    return {
      model,
      reasoningLevel,
      permissionMode,
      ...policy,
      providerOptions: {
        ...providerOptions,
        managedPrograms: true,
        ...(isDelegate(this.ctx, thread.id) && {
          delegated: true,
          webSearch: false,
          anthropicSearch: false,
          anthropicSearchFallback: false,
          allowImageInput: false,
          maxProgramSeconds: 60,
        }),
      },
      instructions: s.instructions,
      envVars: { ZCC_THREAD_ID: thread.id, ZCC_PROJECT_ID: thread.projectId, ZCC_THREAD_STORAGE: root },
    };
  }

  private allowProjectText(s: Session): boolean {
    return this.ctx.plugins?.getSettings?.(s.pluginId)?.values.allowProjectText === true;
  }

  private async construct(s: Session, execution: Execution, abortPending = false, abortBackground = false) {
    const thread = this.current(s);
    const tooling = await packConversationSessionTooling(this.ctx, {
      threadId: thread.id,
      projectId: thread.projectId,
    });
    const machine = serverMachineTools(this.ctx, thread, this.allowProjectText(s));
    s.machines = new Set(machine.map((t) => t.name));
    const delegated = isDelegate(this.ctx, thread.id);
    s.catalog = new Map(
      [
        ...(tooling.dynamicTools ?? []).filter((t) => !machineBound.has(t.name)),
        ...machine,
        projectOverviewTool,
        renameAction,
        delegateTool,
        ...(this.ctx.plugins?.getSettings?.(s.pluginId)?.values.allowImageInput === true
          ? [imageTool]
          : []),
        ...(machine.length && this.ctx.plugins?.getSettings?.(s.pluginId)?.values.allowTransfers === true
          ? [transferTool]
          : []),
        ...(machine.length && this.ctx.plugins?.getSettings?.(s.pluginId)?.values.allowEdits === true
          ? [editTool]
          : []),
        ...(machine.length && this.ctx.plugins?.getSettings?.(s.pluginId)?.values.allowCommands === true
          ? [commandTool]
          : []),
        skillTool,
      ]
        .filter((t) => !delegated || childReads.has(t.name))
        .map((t) => [t.name, t]),
    );
    s.instructions = tooling.instructions;
    const options = await this.options(s, execution);
    const source = await bridgeSource(this.ctx, providerFor(this.ctx, thread.providerId), {
      kind: 'thread',
      threadId: thread.id,
      projectId: thread.projectId,
      model: options.model,
    });
    s.environmentDigest = environmentDigest(source.env);
    this.current(s);
    const client = await createServerBridgeClient({
      ...source,
      onProgramCapacity: (id, jobId, deadline) => {
        const values = this.ctx.plugins?.getSettings?.(s.pluginId)?.values;
        const max = z.int().min(60).max(3600).catch(60).parse(values?.maxProgramSeconds);
        return (
          this.current(s).id === id &&
          deadline <= Date.now() + max * 1000 &&
          this.capacity.change(s, jobId, deadline, Number(values?.maxServerPrograms))
        );
      },
      onSearchPermit: (id, provider) => {
        if (delegated || this.current(s).id !== id || !s.active) return false;
        const settings = this.ctx.plugins?.getSettings(s.pluginId)?.values;
        if (provider === 'anthropic-fallback') {
          return settings?.webSearch === true && settings.anthropicSearch === true &&
            settings.anthropicSearchFallback === true;
        }
        return settings?.[provider === 'anthropic' ? 'anthropicSearch' : 'webSearch'] === true;
      },
      onQuota: async (row) => {
        if (delegated) return;
        const live = this.current(s);
        if (
          row.threadId !== live.id ||
          s.active !== row.turnId ||
          s.providerThreadId !== row.providerThreadId
        )
          return;
        const owner = getThreadProvider(live.providerId);
        const provider = row.provider ?? 'openai';
        const keyName =
          provider === 'openai'
            ? 'OPENAI_API_KEY'
            : provider === 'google'
              ? 'GEMINI_API_KEY'
              : provider === 'anthropic'
                ? 'ANTHROPIC_API_KEY'
                : null;
        if (
          !keyName ||
          !owner?.allowedServerEnvironment?.includes(keyName) ||
          !owner.env?.passthrough.includes(keyName)
        )
          return;
        const result = await owner.serverEnvironment?.({
          kind: 'quota',
          threadId: live.id,
          projectId: live.projectId,
          requestId: row.turnId,
          model: provider + '/' + row.model,
          retryAt: row.retryAt,
        });
        this.current(s);
        if (!result?.[keyName] || !result.routeLabel || s.active !== row.turnId) return;
        return { key: result[keyName]!, label: result.routeLabel };
      },
      onToolCall: (call, signal) => this.tool(s, call, signal),
      onEvent: (event) => this.event(s, event),
      onNotification: (method, payload) => {
        if (s.closed) return;
        this.current(s);
        const row = z
          .object({ threadId: z.literal(thread.id) })
          .passthrough()
          .parse(payload);
        if (method === 'thread/identity') {
          const id = identity.parse(row).providerThreadId;
          if (s.providerThreadId && s.providerThreadId !== id)
            throw new Error('Server provider identity changed');
          s.providerThreadId = id;
          rememberConversationProviderThreadId(this.ctx.db, thread.id, id);
        }
        if (method === 'thread/openWork' && typeof row.open === 'boolean') {
          s.open = row.open;
          setServerThreadOpenWork(this.ctx.db, thread.id, s.open);
          this.idle(s);
        }
      },
      onExit: () => {
        this.capacity.release(s);
        if (s.closed || this.sessions.get(thread.id) !== s) return;
        this.sessions.delete(thread.id);
        clearTimeout(s.timer);
        const live = getConversationThread(this.ctx.db, thread.id);
        if (live && !live.archivedAt && live.status === 'active')
          failActiveConversationTurn(this.ctx, live);
      },
    });
    s.client = client;
    if (s.closed) {
      await client.close();
      throw new Error('Session closed during startup');
    }
    const result = identity.parse(
      await client.request(thread.providerThreadId ? 'thread/resume' : 'thread/start', {
        threadId: thread.id,
        providerId: thread.providerId,
        providerThreadId: thread.providerThreadId ?? undefined,
        cwd: options.envVars.ZCC_THREAD_STORAGE,
        options,
        ...(abortPending ? { abortPending: true } : {}),
        ...(abortBackground ? { abortBackground: true } : {}),
        instructionMode: 'append',
        dynamicTools: [...s.catalog.values()],
      }),
    );
    if (result.providerThreadId !== s.providerThreadId)
      throw new Error('Missing or changed server thread identity');
    this.idle(s);
    return { pendingRequestId: result.pendingRequestId ?? null };
  }

  private session(
    thread: Thread,
    execution: Execution = {},
    abortPending = false,
    abortBackground = false,
  ) {
    if (
      this.stopped ||
      thread.hostId !== SERVER_PLACEMENT_HOST_ID ||
      thread.environmentId !== null ||
      thread.archivedAt
    )
      throw new Error('Invalid server thread');
    const existing = this.sessions.get(thread.id);
    if (existing) {
      this.current(existing);
      return existing;
    }
    if (this.sessions.size >= maxSessions)
      throw new Error('Server conversation capacity reached. Wait for an idle session to close.');
    const source = providerFor(this.ctx, thread.providerId);
    const s: Session = {
      thread,
      pluginId: source.pluginId,
      generation: source.generation,
      providerThreadId: thread.providerThreadId,
      open: false,
      active: null,
      closed: false,
      catalog: new Map(),
      machines: new Set(),
      ready: Promise.resolve({ pendingRequestId: null }),
    };
    this.sessions.set(thread.id, s);
    s.ready = this.construct(s, execution, abortPending, abortBackground).catch(async (error) => {
      await this.release(s);
      throw error;
    });
    return s;
  }

  async resume(thread: Thread) {
    if (!thread.providerThreadId) throw new Error('No saved server identity');
    return this.session(thread).ready;
  }
  async submit({ thread, input, clientRequestId, execution }: Submission) {
    let s = this.session(thread, execution);
    let { pendingRequestId } = await s.ready;
    let options = await this.options(s, execution);
    // A queued prompt is a new authorization boundary. Never replace a child
    // while it owns a running request or a pending background read.
    if (
      pendingRequestId !== clientRequestId &&
      !s.active &&
      getThreadProvider(thread.providerId)?.serverEnvironment
    ) {
      const source = await bridgeSource(this.ctx, providerFor(this.ctx, thread.providerId), {
        kind: 'thread',
        threadId: thread.id,
        projectId: thread.projectId,
        model: options.model,
      });
      const current = this.current(s);
      if (s.environmentDigest !== environmentDigest(source.env)) {
        if (s.open || s.active || pendingRequestId)
          throw Error('Wait for active work to finish before switching accounts.');
        await this.release(s);
        s = this.session(current, execution);
        ({ pendingRequestId } = await s.ready);
        options = await this.options(s, execution);
      }
    }
    this.current(s);
    if (!s.client || !s.providerThreadId) throw new Error('Provider did not start');
    if (pendingRequestId !== clientRequestId) {
      clearTimeout(s.timer);
      try {
        await s.client.request('turn/start', {
          threadId: thread.id,
          providerThreadId: s.providerThreadId,
          clientRequestId,
          input,
          options,
        });
      } finally {
        this.idle(s);
      }
    }
    return { providerThreadId: s.providerThreadId };
  }
  async compact(thread: Thread, clientRequestId: string) {
    await this.submit({
      thread,
      clientRequestId,
      input: createStandaloneBuiltinCompactCommandInput(),
      execution: {},
    });
  }
  hasBackgroundWork(thread: Thread): boolean {
    if (thread.hostId !== SERVER_PLACEMENT_HOST_ID || thread.environmentId !== null) return false;
    return (
      this.sessions.get(thread.id)?.open === true ||
      !!this.ctx.db.sqlite
        .prepare('SELECT 1 FROM thread_open_sessions WHERE thread_id=? LIMIT 1')
        .get(thread.id)
    );
  }
  async stopAllBackgroundTasks(thread: Thread): Promise<void> {
    if (!thread.providerThreadId || !this.hasBackgroundWork(thread)) return;
    const s = this.session(thread, {}, true, true);
    await s.ready;
    this.current(s);
    if (!s.client || !s.providerThreadId) throw new Error('Background worker is unavailable');
    if (s.open) {
      const response = await s.client.request('thread/backgroundTask/stop', {
        threadId: thread.id,
        providerThreadId: s.providerThreadId,
        providerItemId: 'all',
      });
      if (!z.object({ stopped: z.boolean() }).parse(response).stopped && s.open)
        throw new Error('Background programs did not stop');
    }
    s.open = false;
    setServerThreadOpenWork(this.ctx.db, thread.id, false);
    this.idle(s);
  }
  async stopBackgroundTask(thread: Thread, itemId: string): Promise<boolean> {
    if (
      !thread.providerThreadId ||
      !itemId.startsWith('job:') ||
      !z.uuid().safeParse(itemId.slice(4)).success
    )
      return false;
    const session = this.session(thread);
    await session.ready;
    this.current(session);
    if (!session.client || !session.providerThreadId) return false;
    const response = await session.client.request('thread/backgroundTask/stop', {
      threadId: thread.id,
      providerThreadId: session.providerThreadId,
      providerItemId: itemId,
    });
    return z.object({ stopped: z.boolean() }).parse(response).stopped;
  }
  async stop(thread: Thread) {
    let s = this.sessions.get(thread.id);
    if (!s && thread.providerThreadId && thread.status === 'stopping') {
      s = this.session(thread, {}, true);
      await s.ready;
    }
    if (!s) return;
    if (!s.client || !s.providerThreadId || !s.active) {
      if (s.open) return;
      await this.release(s);
      return;
    }
    await s.client.request('thread/stop', {
      threadId: thread.id,
      providerThreadId: s.providerThreadId,
      intent: 'interrupt',
      activeTurnId: s.active,
    });
  }
  private async release(s: Session) {
    if (s.closed) return;
    s.closed = true;
    this.capacity.release(s);
    clearTimeout(s.timer);
    if (this.sessions.get(s.thread.id) === s) this.sessions.delete(s.thread.id);
    if (s.client && s.providerThreadId)
      await s.client
        .request('thread/stop', {
          threadId: s.thread.id,
          providerThreadId: s.providerThreadId,
          intent: 'release',
          activeTurnId: null,
        })
        .catch(() => undefined);
    await s.client?.close();
  }
  async close(thread: Thread) {
    const s = this.sessions.get(thread.id);
    if (s) await this.release(s);
  }
  refreshCatalog(pluginId: string) {
    for (const [id, entry] of this.catalogs) if (entry.pluginId === pluginId) this.catalogs.delete(id);
  }
  async dispose(pluginId?: string) {
    if (!pluginId) {
      this.stopped = true;
      this.idleCompaction.close();
    }
    const matches = (s: { pluginId: string }) => !pluginId || s.pluginId === pluginId;
    const sessions = [...this.sessions.values()].filter(matches);
    await Promise.allSettled(
      sessions.map(async (session) => {
        // A server shutdown preserves the journal for restart. Explicit plugin
        // disable must settle current work so it cannot resume unexpectedly.
        if (pluginId && session.active) {
          const live = getConversationThread(this.ctx.db, session.thread.id);
          if (live && !live.archivedAt) {
            await this.stop(live).catch(() => undefined);
            const current = getConversationThread(this.ctx.db, live.id);
            if (current && current.status === 'active') failActiveConversationTurn(this.ctx, current);
          }
        }
        await this.release(session);
      }),
    );
    const probes = [...this.catalogs].filter(([, entry]) => matches(entry));
    for (const [id] of probes) this.catalogs.delete(id);
    await Promise.allSettled(probes.map(([, entry]) => entry.pending));
  }
}
