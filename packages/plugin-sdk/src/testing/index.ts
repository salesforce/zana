import type {
  PluginCliExecutionResult,
  PluginDatabase,
  PluginInteractionRequest,
  PluginInteractionResult,
  PluginSettingDescriptor,
  PluginSettingValue,
  ZccPluginApi,
  ZccPluginFactory
} from '../server.js';
import { bindPluginServices, createPluginServicesRegistry } from '../server.js';
import { normalizePluginDatabaseBackupOptions, PluginDatabaseBackupError, type PluginDatabaseBackup } from '../database-backup.js';
import type { PluginServicesRegistry, PluginInvitationStatus, PluginPeerLink, PluginApprovalRequest } from '../server.js';
import { enforcePluginCliOutputLimit } from '../server.js';
import { createFakeCliAgents } from './fake-cli-agents.js';
import { normalizeRegisteredAgentTool } from '../internal/host-policy.js';
import { normalizeStarterRegistration, type PluginStarterRegistration } from '../starter-contract.js';

export { scanPublicSdkOnly as experimental_scanPublicSdkOnly } from './public-sdk-only.js';
export type {
  PublicSdkOnlyScan,
  PublicSdkOnlyScanOptions,
  PublicSdkOnlyViolation
} from './public-sdk-only.js';

export function makeThreadResponse(over: { id?: string } = {}): import('../server.js').PluginSdkThreadSummary {
  return {
    id: over.id ?? 'thr-1',
    projectId: 'project-1',
    hostId: 'host-1',
    environmentId: null,
    providerId: 'claude',
    status: 'idle'
  };
}

export class PluginContextStaleError extends Error {
  constructor(pluginId: string) {
    super(`plugin context is stale: ${pluginId}`);
    this.name = 'PluginContextStaleError';
  }
}

export interface FakePluginHarness {
  rpc: Map<string, (args: unknown) => unknown | Promise<unknown>>;
  /** Backups the plugin requested through `storage.backupDatabase`, in order. */
  backups: PluginDatabaseBackup[];
  settings: Record<string, PluginSettingDescriptor>;
  kv: Map<string, unknown>;
  /** Core-held storage epoch behind `sdk.peers.storageEpoch`; set `null` to simulate a host without the fence. */
  storageEpoch: number | null;
  published: Array<{ event: string; payload: unknown }>;
  schedules: Array<{ name: string; cron: string; job: () => void | Promise<void> }>;
  extraSkillRoots: string[];
  extraInstructions: string[];
  extraInstructionProviders: Array<(ctx: { threadId: string; projectId: string }) => string | null>;
  providers: import('../server.js').PluginProviderDeclaration[];
  ptyHarnesses: import('../server.js').PluginPtyHarnessDeclaration[];
  registrations: {
    providerRegistrations: import('../server.js').PluginProviderDeclaration[];
    agentTools: import('../server.js').PluginAgentToolRecord[];
  };
  mentionProviders: import('../server.js').PluginMentionProviderRegistration[];
  /** Normalized `zcc.ui.registerStarter` registrations; a repeated id replaces the earlier one. */
  starters: PluginStarterRegistration[];
  projectTabAvailability: import('../server.js').PluginProjectTabAvailabilityRegistration[];
  agentConfigurers: Array<
    (
      ctx: import('../server.js').PluginAgentConfigureContext
    ) =>
      | import('../server.js').PluginAgentConfigureResult
      | void
      | Promise<import('../server.js').PluginAgentConfigureResult | void>
  >;
  cli: import('../server.js').PluginCliRegistration | null;
  agentTools: import('../server.js').PluginAgentToolRecord[];
  registeredPersonas: import('@zana-ai/zcc-domain/product').PersonaInput[];
  registeredTeams: import('@zana-ai/zcc-domain/product').TeamInput[];
  evaluateDispatchAdmission(
    request: import('../server.js').PluginDispatchAdmissionRequest
  ): Promise<import('@zana-ai/zcc-domain').DispatchAdmissionDecision | null>;
  evaluateToolPolicy(
    request: import('../server.js').PluginToolPolicyRequest
  ): Promise<import('../server.js').PluginToolPolicyDecision | null>;
  httpRoutes: Array<{
    method: import('../server.js').PluginHttpMethod;
    path: string;
    handler: (request: import('../server.js').PluginHttpRequest) =>
      | import('../server.js').PluginHttpResponse
      | Promise<import('../server.js').PluginHttpResponse>;
  }>;
  events: Array<
    | {
        name: import('../server.js').PluginThreadEventName;
        handler: (event: import('../server.js').PluginThreadEvent) => void | Promise<void>;
      }
    | {
        name: 'tool.settled';
        handler: (event: import('../server.js').ToolSettledEvent) => void | Promise<void>;
      }
  >;
  /** Drive `zcc.sdk.cliAgents`: `setAgents([...])` seeds list/get/snapshots, `emit(event)` pushes a delta; `insertCalls`/`submitCalls`, `denyNext`, `answerApproval`, `setDirty`, `setGrants` script the write methods with the production byte rules. */
  cliAgents: import('./fake-cli-agents.js').FakeCliAgentsHarness;
  sdk: {
    stub(path: string, implementation: (...args: never[]) => unknown): void;
    callsTo(path: string): unknown[][];
  };
  behavior: {
    callRpc(name: string, args?: unknown): Promise<unknown>;
    runCli(
      argv: string[],
      context?: { projectId?: string; threadId?: string; cwd?: string }
    ): Promise<PluginCliExecutionResult>;
    emitThreadEvent(
      name: import('../server.js').PluginThreadEventName,
      payload: {
        thread?: import('../server.js').PluginSdkThreadSummary;
        lastAssistantText?: string | null;
        error?: string | null;
      }
    ): Promise<{ errors: unknown[] }>;
  };
  lifecycle: {
    dispose(): Promise<void>;
  };
  /** What `zcc.remoteEnvironment` recorded: the provider, how often a refresh was requested. */
  remoteEnvironment: {
    provider: (() => unknown) | null;
    refreshCount: number;
    /** Call the registered provider the way the host would. Rejects when none is registered. */
    resolve(): Promise<unknown>;
  };
  /** Current connection provider and generation cancellation signal. */
  sshConnections: { provider: import('../ssh-connections.js').PluginSshConnectionProvider | null; signal: AbortSignal };
  /** The current `zcc.status` message, or null once the plugin calls `configured()`. */
  needsConfiguration: string | null;
  setSettings(values: Record<string, PluginSettingValue | undefined>): void;
  callRpc(name: string, args?: unknown): Promise<unknown>;
  runSchedule(name?: string): Promise<void>;
  runCli(
    argv: string[],
    context?: { projectId?: string; threadId?: string; cwd?: string }
  ): Promise<PluginCliExecutionResult>;
  emitThreadEvent(
    name: import('../server.js').PluginThreadEventName,
    payload: {
      thread?: import('../server.js').PluginSdkThreadSummary;
      lastAssistantText?: string | null;
      error?: string | null;
    }
  ): Promise<{ errors: unknown[] }>;
  callAgentTool(
    name: string,
    input: unknown,
    ctx?: { threadId?: string; projectId?: string }
  ): Promise<unknown>;
  submitInteraction(value: unknown): void;
  cancelInteraction(): void;
  /**
   * Stand in for the person approving a Zana-drawn sheet: returns a token
   * that `ui.experimental_consumeApproval` accepts once, for exactly this
   * binding.
   */
  approve(binding: import('../server.js').PluginApprovalBinding): string;
  reload(factory: ZccPluginFactory): Promise<void>;
  dispose(): Promise<void>;
}

export interface FakePluginHost {
  zcc: ZccPluginApi;
  /** Alias of `zcc` for leftover BB-shaped plugin tests. */
  bb: ZccPluginApi;
  harness: FakePluginHarness;
}

export interface FakePluginHostOptions {
  /** Explicit stand-in for main's approval sheet; defaults to unavailable. */
  requestToolApproval?: import('../server.js').PluginUi['requestToolApproval'];
  pluginId?: string;
  agentSkillIds?: readonly string[];
  spawnThread?: (args: import('../server.js').PluginSdkThreadSpawnArgs) => Promise<{ id: string }>;
  getThread?: (args: { threadId: string }) => Promise<
    import('../server.js').PluginSdkThreadSummary | null
  >;
  listThreadEvents?: (args: import('../server.js').PluginSdkThreadEventListArgs) => Promise<import('../server.js').PluginSdkThreadEventRow[]>;
  postThreadMessage?: (args: { threadId: string; text: string }) => Promise<void>;
  postThreadMessageOnce?: (args: { threadId: string; text: string; requestId: string }) => Promise<void>;
  threadStorageFiles?: import('../server.js').PluginSdkThreads['storageFiles'];
  sendThread?: (args: import('../server.js').PluginSdkThreadSendArgs) => Promise<{ id: string }>;
  stopThread?: (args: { threadId: string }) => Promise<{ ok: true }>;
  threadOutput?: (args: { threadId: string }) => Promise<import('../server.js').PluginSdkThreadOutput>;
  defaultExecutionOptions?: (args: { threadId: string }) => Promise<
    import('../server.js').PluginSdkExecutionOptions
  >;
  getEnvironment?: (args: { environmentId: string }) => Promise<
    import('../server.js').PluginSdkEnvironment
  >;
  readWorkspaceFile?: (args: import('../server.js').PluginSdkFileReadArgs) => Promise<
    import('../server.js').PluginSdkFileReadResult
  >;
  listProviders?: (args?: { environmentId?: string }) => Promise<
    import('../server.js').PluginSdkProviderInfo[]
  >;
  loadProviderModels?: (args: { environmentId?: string; providerId: string }) => Promise<
    import('../server.js').PluginSdkModelCatalog
  >;
  archiveThread?: (args: { threadId: string }) => Promise<{ id: string }>;
  forkThread?: (args: {
    threadId: string;
    sourceSeqEnd?: number;
    visibility?: 'visible' | 'hidden';
    agentContextSeed?: unknown[];
    title?: string;
  }) => Promise<{ id: string }>;
  listThreads?: (args: import('../server.js').PluginSdkThreadListArgs) => Promise<import('../server.js').PluginSdkThreadSummary[]>;
  listQueuedMessages?: (args: { threadId: string }) => Promise<Array<{ id: string }>>;
  createQueuedMessage?: (args: {
    threadId: string;
    input: unknown[];
    senderThreadId?: string;
  }) => Promise<{ id: string }>;
  unarchiveThread?: (args: { threadId: string }) => Promise<{ id: string }>;
  getPluginMetadata?: (args: {
    threadId: string;
    pluginId?: string;
  }) => Promise<import('@zana-ai/zcc-domain/thread-runtime').JsonObject>;
  updatePluginMetadata?: (args: {
    threadId: string;
    pluginId?: string;
    set?: import('@zana-ai/zcc-domain/thread-runtime').JsonObject;
    remove?: readonly string[];
  }) => Promise<import('@zana-ai/zcc-domain/thread-runtime').JsonObject>;
  pushInbox?: ZccPluginApi['sdk']['inbox']['push'];
  setProjectIcon?: ZccPluginApi['sdk']['projects']['setIcon'];
  listProjects?: () =>
    | Array<{ id: string; name: string; path?: string; icon?: import('@zana-ai/zcc-domain').ProjectIcon; color?: import('@zana-ai/zcc-domain/project-colors').ProjectColor }>
    | Promise<Array<{ id: string; name: string; path?: string; icon?: import('@zana-ai/zcc-domain').ProjectIcon; color?: import('@zana-ai/zcc-domain/project-colors').ProjectColor }>>;
  database?: PluginDatabase;
  /** Real backup behaviour for tests that need one; the default records a metadata-only backup. */
  backupDatabase?: ZccPluginApi['storage']['backupDatabase'];
  experimental_callHostRpc?: (call: {
    method: string;
    input: unknown;
    hostId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => unknown | Promise<unknown>;
  /** Shared registry so two fake hosts can provide/use each other. */
  services?: PluginServicesRegistry;
}

/** The fields a host-signed approval covers, in signing order. */
function approvalKey(binding: unknown): string {
  const row = binding && typeof binding === 'object' ? (binding as Record<string, unknown>) : {};
  return JSON.stringify(['action', 'target', 'targetLabel', 'subject', 'revision', 'confirmText', 'threadId', 'invocationId'].map((key) => row[key] ?? ''));
}

export function createFakePluginHost(options?: FakePluginHostOptions): FakePluginHost {
  const pluginId = options?.pluginId ?? 'test';
  // Tokens from `harness.approve`, keyed to the binding they cover; consumed once.
  const approvals = new Map<string, string>();
  let approvalSequence = 0;
  const requestToolApproval: ZccPluginApi['ui']['requestToolApproval'] = async request => {
    assertLive();
    return options?.requestToolApproval?.(request) ?? { approved: false, reason: 'unavailable' };
  };
  const consumeApproval: ZccPluginApi['ui']['consumeApproval'] = async request => {
    assertLive();
    const token = request && typeof request === 'object' ? request.token : undefined;
    if (typeof token !== 'string' || approvals.get(token) !== approvalKey(request.binding)) return false;
    approvals.delete(token);
    return true;
  };
  const kv = new Map<string, unknown>();
  const backups: PluginDatabaseBackup[] = [];
  const rpc = new Map<string, (args: unknown) => unknown | Promise<unknown>>();
  const settings: Record<string, PluginSettingDescriptor> = {};
  let settingValues: Record<string, PluginSettingValue | undefined> = {};
  const settingListeners: Array<(next: Record<string, PluginSettingValue | undefined>) => void> = [];
  const published: Array<{ event: string; payload: unknown }> = [];
  const schedules: Array<{ name: string; cron: string; job: () => void | Promise<void> }> = [];
  const extraSkillRoots: string[] = [];
  const extraInstructions: string[] = [];
  const extraInstructionProviders: FakePluginHarness['extraInstructionProviders'] = [];
  const providers: FakePluginHarness['providers'] = [];
  const ptyHarnesses: FakePluginHarness['ptyHarnesses'] = [];
  const mentionProviders: FakePluginHarness['mentionProviders'] = [];
  const starters: PluginStarterRegistration[] = [];
  const projectTabAvailability: FakePluginHarness['projectTabAvailability'] = [];
  const agentConfigurers: FakePluginHarness['agentConfigurers'] = [];
  const agentTools: import('../server.js').PluginAgentToolRecord[] = [];
  const registeredPersonas: import('@zana-ai/zcc-domain/product').PersonaInput[] = [];
  const registeredTeams: import('@zana-ai/zcc-domain/product').TeamInput[] = [];
  const interactions = new Map<string, import('@zana-ai/zcc-domain').InteractionContract>();
  const httpRoutes: FakePluginHarness['httpRoutes'] = [];
  const events: FakePluginHarness['events'] = [];
  const dispatchAdmissionHandlers: Array<
    (
      request: import('../server.js').PluginDispatchAdmissionRequest
    ) => import('@zana-ai/zcc-domain').DispatchAdmissionDecision | Promise<import('@zana-ai/zcc-domain').DispatchAdmissionDecision>
  > = [];
  const toolPolicyHandlers: Array<
    (
      request: import('../server.js').PluginToolPolicyRequest
    ) => import('../server.js').PluginToolPolicyDecision | Promise<import('../server.js').PluginToolPolicyDecision>
  > = [];
  let cliRegistration: import('../server.js').PluginCliRegistration | null = null;
  const disposeHooks: Array<() => void | Promise<void>> = [];
  let needsConfiguration: string | null = null;
  let stale = false;
  const connectionLifetime = new AbortController();
  const sshConnections: FakePluginHarness['sshConnections'] = { provider: null, signal: connectionLifetime.signal };
  const remoteEnvironmentState: { provider: (() => unknown) | null; refreshCount: number } = {
    provider: null,
    refreshCount: 0
  };
  let pendingInteraction:
    | { resolve: (result: PluginInteractionResult) => void }
    | null = null;

  const assertLive = (): void => {
    if (stale) throw new PluginContextStaleError(pluginId);
  };
  const fakeCliAgents = createFakeCliAgents(assertLive, hook => { disposeHooks.push(hook); });
  const sdkStubs = new Map<string, (...args: unknown[]) => unknown>();
  const sdkCalls: Array<{ path: string; args: unknown[] }> = [];
  function invokeSdk(path: string, fallback: (() => unknown) | undefined, ...args: unknown[]): unknown {
    sdkCalls.push({ path, args });
    const stub = sdkStubs.get(path);
    if (stub) return stub(...args);
    if (fallback) return fallback();
    throw new Error(`zcc.sdk.${path} is not stubbed`);
  }

  const servicesRegistry = options?.services ?? createPluginServicesRegistry();
  const services = bindPluginServices(pluginId, servicesRegistry, (hook) => {
    disposeHooks.push(hook);
  });

  const deviceKey = crypto.getRandomValues(new Uint8Array(32));
  const api: ZccPluginApi = {
    sshConnections: { register(provider) {
      assertLive();
      if (sshConnections.provider) throw new Error('SSH connection provider already registered');
      if (!provider || typeof provider.owns !== 'function' || typeof provider.prepare !== 'function') throw new Error('Invalid SSH connection provider');
      sshConnections.provider = provider;
    } },
    pluginId,
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined
    },
    settings: {
      define(descriptors) {
        Object.assign(settings, descriptors);
        return {
          async get() {
            const next: Record<string, PluginSettingValue | undefined> = {};
            for (const [key, descriptor] of Object.entries(descriptors)) {
              next[key] = settingValues[key] ?? descriptor.default;
            }
            return next;
          },
          onChange(listener) {
            settingListeners.push(listener);
          }
        };
      }
    },
    storage: {
      async deviceKey() { assertLive(); return deviceKey.slice(); },
      kv: {
        async get<T>(key: string) {
          return kv.get(key) as T | undefined;
        },
        async set(key, value) {
          assertLive();
          kv.set(key, value);
        },
        async delete(key) {
          kv.delete(key);
        },
        async list(prefix) {
          return [...kv.keys()].filter((key) => (prefix ? key.startsWith(prefix) : true));
        }
      },
      database() {
        if (options?.database) return options.database;
        const rows = new Map<string, unknown[]>();
        return {
          runScript() {
            /* no-op in harness */
          },
          prepare(sql: string) {
            return {
              all: () => rows.get(sql) ?? [],
              get: () => (rows.get(sql) ?? [])[0],
              run: () => ({ changes: 0 })
            };
          },
          migrate() {
            /* no-op in harness */
          },
          transaction(fn) {
            return fn();
          }
        };
      },
      async backupDatabase(backupOptions) {
        assertLive();
        if (options?.backupDatabase) {
          const backup = await options.backupDatabase(backupOptions);
          backups.push(backup);
          return backup;
        }
        const { name } = normalizePluginDatabaseBackupOptions(backupOptions);
        if (backupOptions.signal?.aborted) throw new PluginDatabaseBackupError('aborted', 'database backup aborted');
        const backup: PluginDatabaseBackup = {
          backupId: `fake-backup-${backups.length + 1}`,
          name,
          path: `/fake-plugin-data/${pluginId}/backups/${name}.db`,
          bytes: 0,
          sha256: '0'.repeat(64),
          createdAt: Date.now()
        };
        backups.push(backup);
        return backup;
      }
    },
    sandbox: { hostFile: async () => null, hostService: async () => ({ ok: false, reason: 'unavailable' as const }) },
    http: {
      route(method, path, handler) {
        assertLive();
        httpRoutes.push({ method, path, handler });
      }
    },
    cli: {
      register(registration) {
        assertLive();
        if (cliRegistration) throw new Error('cli command is already registered');
        cliRegistration = registration;
      }
    },
    events: {
      on(name: string, handler: unknown) {
        events.push({ name, handler } as (typeof events)[number]);
      }
    },
    hooks: {
      on(handler) {
        assertLive();
        if (dispatchAdmissionHandlers.length > 0) throw new Error('only one dispatch admission handler is allowed per plugin');
        dispatchAdmissionHandlers.push(handler);
      },
      onToolPolicy(handler) {
        assertLive();
        if (toolPolicyHandlers.length > 0) throw new Error('only one tool policy handler is allowed per plugin');
        toolPolicyHandlers.push(handler);
      }
    },
    sdk: {
      experimental_promptHistory: {list: async args => invokeSdk('experimental_promptHistory.list', async () => ({entries:[], nextCursor:null}), args) as ReturnType<ZccPluginApi['sdk']['experimental_promptHistory']['list']>},
      assistant: {
        models: ['haiku', 'gpt-5.4-mini'],
        complete: async (args) => invokeSdk('assistant.complete', async () => { throw new Error('zcc.sdk is not available in this runtime'); }, args) as ReturnType<ZccPluginApi['sdk']['assistant']['complete']>
      },
      capabilities: {
        async forThread() {
          return { capabilities: [] };
        },
        async forExecution() {
          return { capabilities: [] };
        }
      },
      system: { defaultHost: async () => invokeSdk('system.defaultHost', async () => null, undefined) as Promise<{ id: string } | null> },
      hosts: {
        async list(args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('hosts.list', undefined, args) as Promise<Array<{ id: string; name: string }>>;
        }
      },
      peers: {
        async localIdentity() {
          assertLive();
          return invokeSdk('peers.localIdentity', undefined) as ReturnType<ZccPluginApi['sdk']['peers']['localIdentity']>;
        },
        async storageEpoch() {
          assertLive();
          return invokeSdk('peers.storageEpoch', () => harness.storageEpoch) as Promise<number | null>;
        },
        async advanceStorageEpoch(expected) {
          assertLive();
          return invokeSdk('peers.advanceStorageEpoch', () => {
            if (harness.storageEpoch === null) throw new Error('plugin storage epoch unavailable');
            if (harness.storageEpoch !== expected) throw new Error('storage epoch mismatch');
            return ++harness.storageEpoch;
          }, expected) as Promise<number>;
        },
        async features() {
          assertLive();
          return invokeSdk('peers.features', () => ({ lifecycle: false, introductions: false, installer: false, invitations: false })) as ReturnType<ZccPluginApi['sdk']['peers']['features']>;
        },
        async enrolled(args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.enrolled', undefined, args) as ReturnType<ZccPluginApi['sdk']['peers']['enrolled']>;
        },
        async enable(peerId, args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.enable', undefined, peerId, args) as ReturnType<ZccPluginApi['sdk']['peers']['enable']>;
        },
        async revoke(peerId, args) {
          assertLive();
          await invokeSdk('peers.revoke', undefined, peerId, args);
        },
        async introduce(peerId, args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.introduce', undefined, peerId, args) as ReturnType<ZccPluginApi['sdk']['peers']['introduce']>;
        },
        async createInvitation(args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.createInvitation', undefined, args) as Promise<{ invitationId: string; token: string; expiresAt: number; code: string }>;
        },
        async redeemInvitation(args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.redeemInvitation', undefined, args) as Promise<PluginInvitationStatus>;
        },
        async invitationStatus(args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.invitationStatus', undefined, args) as Promise<PluginInvitationStatus>;
        },
        async listInvitations(args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.listInvitations', () => [], args) as Promise<PluginInvitationStatus[]>;
        },
        async invitationApproval(args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.invitationApproval', undefined, args) as Promise<PluginApprovalRequest>;
        },
        async decideInvitation(args) {
          assertLive();
          args.signal?.throwIfAborted();
          return invokeSdk('peers.decideInvitation', undefined, args) as Promise<PluginInvitationStatus>;
        },
        async cancelInvitation(args) {
          assertLive();
          args.signal?.throwIfAborted();
          await invokeSdk('peers.cancelInvitation', undefined, args);
        },
        async peerLinks(args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.peerLinks', () => [], args) as Promise<PluginPeerLink[]>;
        },
        async setPeerLinkNote(peerId, args) {
          assertLive();
          args.signal?.throwIfAborted();
          await invokeSdk('peers.setPeerLinkNote', () => undefined, peerId, args);
        },
        async reconnectPeer(peerId, args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.reconnectPeer', undefined, peerId, args) as Promise<PluginPeerLink[]>;
        },
        async list(args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.list', undefined, args) as ReturnType<ZccPluginApi['sdk']['peers']['list']>;
        },
        async call(peerId, method, body, args) {
          assertLive();
          args?.signal?.throwIfAborted();
          return invokeSdk('peers.call', undefined, { peerId, method, body, ...args });
        },
        handle(_method, _handler) {
          assertLive();
        }
      },
      threads: {
        interactions: {
          async list(args) {
            assertLive();
            return invokeSdk('threads.interactions.list', () => [], args) as ReturnType<ZccPluginApi['sdk']['threads']['interactions']['list']>;
          },
          async resolve(args) {
            assertLive();
            return invokeSdk('threads.interactions.resolve', undefined, args) as ReturnType<ZccPluginApi['sdk']['threads']['interactions']['resolve']>;
          }
        },
        messageSources: true,
        async search(args) {
          return invokeSdk('threads.search', undefined, args) as ReturnType<ZccPluginApi['sdk']['threads']['search']>;
        },
        async spawn(args) {
          if (!options?.spawnThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.spawnThread(args);
        },
        async get(args) {
          return invokeSdk(
            'threads.get',
            options?.getThread ? () => options.getThread!(args) : undefined,
            args
          ) as Promise<import('../server.js').PluginSdkThreadSummary | null>;
        },
        events: {
          async list(args) {
            if (!options?.listThreadEvents) {
              throw new Error('zcc.sdk is not available in this runtime');
            }
            return options.listThreadEvents(args);
          }
        },
        async postMessage(args) {
          if (!options?.postThreadMessage) throw new Error('Thread message posting is unavailable');
          await options.postThreadMessage(args);
        },
        ...(options?.postThreadMessageOnce ? { postMessageOnce: options.postThreadMessageOnce } : {}),
        ...(options?.threadStorageFiles ? { storageFiles: options.threadStorageFiles } : {}),
        async send(args) {
          if (!options?.sendThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.sendThread(args);
        },
        async stop(args) {
          if (!options?.stopThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.stopThread(args);
        },
        async output(args) {
          if (!options?.threadOutput) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.threadOutput(args);
        },
        async defaultExecutionOptions(args) {
          if (!options?.defaultExecutionOptions) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.defaultExecutionOptions(args);
        },
        async archive(args) {
          if (!options?.archiveThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.archiveThread(args);
        },
        async fork(args) {
          if (!options?.forkThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          const record = args as {
            sourceThreadId?: string;
            threadId?: string;
            sourceSeqEnd?: number;
            visibility?: 'visible' | 'hidden';
            agentContextSeed?: unknown[];
            title?: string;
          };
          const threadId = typeof record.sourceThreadId === 'string' && record.sourceThreadId.trim()
            ? record.sourceThreadId.trim()
            : record.threadId ?? '';
          return options.forkThread({
            threadId,
            ...(typeof record.sourceSeqEnd === 'number' ? { sourceSeqEnd: record.sourceSeqEnd } : {}),
            ...(record.visibility ? { visibility: record.visibility } : {}),
            ...(record.agentContextSeed ? { agentContextSeed: record.agentContextSeed } : {}),
            ...(record.title ? { title: record.title } : {})
          });
        },
        async list(args) {
          if (!options?.listThreads) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.listThreads(args ?? {});
        },
        queuedMessages: {
          async list(args) {
            if (!options?.listQueuedMessages) {
              throw new Error('zcc.sdk is not available in this runtime');
            }
            return options.listQueuedMessages(args);
          },
          async create(args) {
            if (!options?.createQueuedMessage) {
              throw new Error('zcc.sdk is not available in this runtime');
            }
            return options.createQueuedMessage(args);
          }
        },
        async unarchive(args) {
          if (!options?.unarchiveThread) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.unarchiveThread(args);
        },
        async getPluginMetadata(args) {
          if (!options?.getPluginMetadata) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.getPluginMetadata(args);
        },
        async updatePluginMetadata(args) {
          if (!options?.updatePluginMetadata) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.updatePluginMetadata(args);
        }
      },
      inbox: {
        search: async (args) => invokeSdk('inbox.search', async () => { throw new Error('zcc.sdk is not available in this runtime'); }, args) as ReturnType<ZccPluginApi['sdk']['inbox']['search']>,
        read: async (args) => invokeSdk('inbox.read', async () => { throw new Error('zcc.sdk is not available in this runtime'); }, args) as ReturnType<ZccPluginApi['sdk']['inbox']['read']>,
        async push(args) {
          if (!options?.pushInbox) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.pushInbox(args);
        }
      },
      projects: {
        async list() {
          if (!options?.listProjects) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.listProjects();
        },
        async setIcon(args) {
          if (!options?.setProjectIcon) throw new Error('zcc.sdk is not available in this runtime');
          await options.setProjectIcon(args);
        }
      },
      environments: {
        pullRequest: async (args) => invokeSdk('environments.pullRequest', async () => ({ pullRequest: null }), args) as ReturnType<ZccPluginApi['sdk']['environments']['pullRequest']>,
        async get(args) {
          if (!options?.getEnvironment) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.getEnvironment(args);
        }
      },
      files: {
        readProject: async (args) => invokeSdk('files.readProject', undefined, args) as ReturnType<ZccPluginApi['sdk']['files']['readProject']>,
        writeProject: async (args) => invokeSdk('files.writeProject', undefined, args) as ReturnType<ZccPluginApi['sdk']['files']['writeProject']>,
        write: async (args) => { await invokeSdk('files.write', async () => undefined, args); },
        async read(args) {
          return invokeSdk(
            'files.read',
            options?.readWorkspaceFile ? () => options.readWorkspaceFile!(args) : undefined,
            args
          ) as Promise<import('../server.js').PluginSdkFileReadResult>;
        }
      },
      library: {
        async list(args) {
          return invokeSdk('library.list', undefined, args) as Promise<
            import('../server.js').PluginSdkLibraryDoc[]
          >;
        },
        async read(args) {
          return invokeSdk('library.read', undefined, args) as Promise<
            { ok: true; content: string } | { ok: false; message: string }
          >;
        },
        async write(args) {
          return invokeSdk('library.write', undefined, args) as Promise<
            { ok: true } | { ok: false; message: string }
          >;
        }
      },
      providers: {
        async usage(args) { return invokeSdk('providers.usage', async () => ({supported:false}), args) as ReturnType<ZccPluginApi['sdk']['providers']['usage']>; },
        async list(args) {
          if (!options?.listProviders) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.listProviders(args);
        },
        async models(args) {
          if (!options?.loadProviderModels) {
            throw new Error('zcc.sdk is not available in this runtime');
          }
          return options.loadProviderModels(args);
        }
      },
      harnessRouting: {
        descriptors: async (input) => invokeSdk('harnessRouting.descriptors', () => [], input) as Awaited<ReturnType<ZccPluginApi['sdk']['harnessRouting']['descriptors']>>,
        read: async (scope) => invokeSdk('harnessRouting.read', () => null, scope) as Awaited<ReturnType<ZccPluginApi['sdk']['harnessRouting']['read']>>,
        write: async (scope, value) => { await invokeSdk('harnessRouting.write', () => undefined, scope, value); },
        check: async (scope, value) => invokeSdk('harnessRouting.check', () => ({ ok: true }), scope, value) as Awaited<ReturnType<ZccPluginApi['sdk']['harnessRouting']['check']>>
      },
      cliAgents: {
        list: async (args) => (invokeSdk('cliAgents.list', () => fakeCliAgents.api.list(args), args) as ReturnType<ZccPluginApi['sdk']['cliAgents']['list']>),
        get: async (id, args) => (invokeSdk('cliAgents.get', () => fakeCliAgents.api.get(id, args), id, args) as ReturnType<ZccPluginApi['sdk']['cliAgents']['get']>),
        insertText: async (id, text, args) => (invokeSdk('cliAgents.insertText', () => fakeCliAgents.api.insertText(id, text, args), id, text, args) as ReturnType<ZccPluginApi['sdk']['cliAgents']['insertText']>),
        submitText: async (id, text, args) => (invokeSdk('cliAgents.submitText', () => fakeCliAgents.api.submitText(id, text, args), id, text, args) as ReturnType<ZccPluginApi['sdk']['cliAgents']['submitText']>),
        canSubmit: () => fakeCliAgents.api.canSubmit(),
        subscribe(args) {
          return invokeSdk('cliAgents.subscribe', () => fakeCliAgents.api.subscribe(args), args) as { dispose(): void };
        }
      },
      experimental_desktopBrowsers: {
        listInstances: (input) => invokeSdk('experimental_desktopBrowsers.listInstances', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['listInstances']>,
        listTabs: (input) => invokeSdk('experimental_desktopBrowsers.listTabs', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['listTabs']>,
        createTab: (input) => invokeSdk('experimental_desktopBrowsers.createTab', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['createTab']>,
        acquireControl: (input) => invokeSdk('experimental_desktopBrowsers.acquireControl', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['acquireControl']>,
        openConnection: (input) => invokeSdk('experimental_desktopBrowsers.openConnection', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['openConnection']>,
        releaseControl: (input) => invokeSdk('experimental_desktopBrowsers.releaseControl', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['releaseControl']>,
        revealTab: (input) => invokeSdk('experimental_desktopBrowsers.revealTab', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['revealTab']>,
        closeTab: (input) => invokeSdk('experimental_desktopBrowsers.closeTab', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['closeTab']>,
        captureTab: (input) => invokeSdk('experimental_desktopBrowsers.captureTab', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['captureTab']>,
        listImportSources: (input) => invokeSdk('experimental_desktopBrowsers.listImportSources', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['listImportSources']>,
        importCookies: (input) => invokeSdk('experimental_desktopBrowsers.importCookies', undefined, input) as ReturnType<ZccPluginApi['sdk']['experimental_desktopBrowsers']['importCookies']>,
        subscribe(input) {
          return invokeSdk('experimental_desktopBrowsers.subscribe', undefined, input) as { dispose(): void };
        }
      }
    },
    host: {
      async projectCall(request) {
        const projectId = typeof request?.projectId === 'string' ? request.projectId.trim() : '';
        const method = typeof request?.method === 'string' ? request.method.trim() : '';
        if (!projectId || !method || !options?.experimental_callHostRpc) {
          throw new Error('invalid project host call');
        }
        const { timeoutMs } = request;
        if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 90_000)) {
          throw new Error('Invalid project host timeout');
        }
        const result = await options.experimental_callHostRpc({
          method,
          input: request.input,
          hostId: request.hostId ?? 'test'
        });
        return { result: (result ?? null) as import('@zana-ai/zcc-domain').ContractJson };
      },
      async experimental_call(method, input) {
        if (!options?.experimental_callHostRpc) {
          throw new Error('zcc.host is not available in this runtime');
        }
        return options.experimental_callHostRpc({ method, input, hostId: 'test' });
      },
      experimental_client() {
        return {
          async call(method, input, callOptions) {
            if (!options?.experimental_callHostRpc) {
              throw new Error('zcc.host is not available in this runtime');
            }
            return options.experimental_callHostRpc({
              method,
              input,
              hostId: callOptions?.hostId ?? 'test',
              signal: callOptions?.signal,
              timeoutMs: callOptions?.timeoutMs
            });
          },
          experimental_onSignal() { return () => undefined; },
          experimental_onWorkerExit() {
            return () => undefined;
          }
        };
      }
    },
    rpc: {
      method(name, handler) {
        assertLive();
        if (!name.trim()) throw new Error('rpc method name is required');
        rpc.set(name, handler as (args: unknown) => unknown);
      },
      register(_contract, handlers) {
        assertLive();
        for (const [name, handler] of Object.entries(handlers)) {
          if (typeof handler === 'function') rpc.set(name, handler as (args: unknown) => unknown);
        }
      }
    },
    realtime: {
      publish(event, payload) {
        assertLive();
        published.push({ event, payload });
      }
    },
    process: {
      async spawn() {
        throw new Error('process.spawn is not available in the testing host');
      }
    },
    background: {
      service(_name, start) {
        void Promise.resolve(start()).then((stop) => {
          if (typeof stop === 'function') disposeHooks.push(stop);
        });
      },
      schedule(cronOrName, jobOrCron, maybeJob?) {
        assertLive();
        const named = typeof jobOrCron === 'string';
        const cron = named ? jobOrCron : cronOrName;
        const job = named ? maybeJob : jobOrCron;
        if (typeof job === 'function') {
          schedules.push({
            name: named ? cronOrName : '',
            cron,
            job: job as () => void | Promise<void>
          });
        }
      }
    },
    remoteEnvironment: {
      provide(resolve) {
        assertLive();
        if (typeof resolve !== 'function') throw new Error('remoteEnvironment.provide requires a function');
        if (remoteEnvironmentState.provider) throw new Error('remoteEnvironment.provide is already registered');
        remoteEnvironmentState.provider = resolve;
        disposeHooks.push(() => { remoteEnvironmentState.provider = null; });
      },
      refresh() {
        assertLive();
        remoteEnvironmentState.refreshCount += 1;
      }
    },
    agents: {
      contributeInstructions(textOrProvider) {
        if (typeof textOrProvider === 'function') {
          if (extraInstructionProviders.length > 0) {
            throw new Error('contributeInstructions is already registered');
          }
          extraInstructionProviders.push(textOrProvider);
          return;
        }
        extraInstructions.length = 0;
        const trimmed = typeof textOrProvider === 'string' ? textOrProvider.trim() : '';
        if (trimmed) extraInstructions.push(trimmed);
      },
      contributeSkills(rootPaths) {
        extraSkillRoots.push(...rootPaths);
      },
      registerTool(registration) {
        const record = normalizeRegisteredAgentTool({
          pluginId,
          tool: registration
        });
        if (agentTools.some((existing) => existing.name === record.name)) {
          throw new Error(`tool "${record.name}" is already registered`);
        }
        agentTools.push(record);
      },
      experimental_registerProvider: (declaration) => {
        assertLive();
        providers.push(declaration);
        return {
          id: declaration.id,
          unregister() {
            const index = providers.indexOf(declaration);
            if (index >= 0) providers.splice(index, 1);
          }
        };
      },
      experimental_registerPtyHarness: (declaration) => {
        assertLive();
        ptyHarnesses.push(declaration);
        return {
          id: declaration.id,
          unregister() {
            const index = ptyHarnesses.indexOf(declaration);
            if (index >= 0) ptyHarnesses.splice(index, 1);
          }
        };
      },
      configure(provider) {
        agentConfigurers.push(provider);
      },
      registerPersonas(personas) {
        assertLive();
        registeredPersonas.length = 0;
        registeredPersonas.push(...personas);
      },
      registerTeams(teams) {
        assertLive();
        registeredTeams.length = 0;
        registeredTeams.push(...teams);
      }
    },
    ui: {
      requestToolApproval,
      requestApproval: requestToolApproval,
      experimental_requestApproval: requestToolApproval,
      consumeApproval,
      experimental_consumeApproval: consumeApproval,
      requestInput(_request: PluginInteractionRequest) {
        assertLive();
        return new Promise<PluginInteractionResult>((resolve) => {
          pendingInteraction = { resolve };
        });
      },
      registerMentionProvider(registration) {
        assertLive();
        mentionProviders.push(registration);
      },
      registerStarter(registration) {
        assertLive();
        const starter = normalizeStarterRegistration(registration);
        const index = starters.findIndex((row) => row.id === starter.id);
        if (index >= 0) starters[index] = starter;
        else starters.push(starter);
      },
      registerProjectTabAvailability(registration) {
        assertLive();
        const index = projectTabAvailability.findIndex((row) => row.tabId === registration.tabId);
        if (index >= 0) projectTabAvailability[index] = registration;
        else projectTabAvailability.push(registration);
      },
      interactions: {
        async get(interactionId) {
          assertLive();
          return interactions.get(interactionId) ?? null;
        },
        async upsert(input) {
          assertLive();
          const existing = [...interactions.values()].find(
            (row) => row.projectId === input.projectId && row.correlationId === input.correlationId
          );
          if (existing) return existing;
          const now = Date.now();
          const row: import('@zana-ai/zcc-domain').InteractionContract = {
            id: `interaction_${interactions.size + 1}`,
            pluginId,
            projectId: input.projectId,
            correlationId: input.correlationId,
            kind: input.kind,
            payload: input.payload,
            status: 'pending',
            generation: 1,
            createdAt: now,
            updatedAt: now,
            acknowledgedAt: null,
            terminalAt: null,
            expiresAt: null
          };
          interactions.set(row.id, row);
          return row;
        },
        async acknowledge(request) {
          assertLive();
          const existing = interactions.get(request.interactionId);
          if (!existing || existing.generation !== request.generation) {
            throw new Error('Interaction acknowledgement is stale or no longer pending');
          }
          const next = { ...existing, status: 'acknowledged' as const, generation: existing.generation + 1, acknowledgedAt: Date.now(), updatedAt: Date.now() };
          interactions.set(next.id, next);
          return next;
        },
        async cancel(request) {
          assertLive();
          const existing = interactions.get(request.interactionId);
          if (!existing || existing.generation !== request.generation) {
            throw new Error('Interaction cancellation is stale or already terminal');
          }
          const next = { ...existing, status: 'cancelled' as const, generation: existing.generation + 1, terminalAt: Date.now(), updatedAt: Date.now() };
          interactions.set(next.id, next);
          return next;
        }
      }
    },
    status: {
      needsConfiguration(message) {
        needsConfiguration = message;
      },
      configured() {
        needsConfiguration = null;
      }
    },
    services,
    onDispose(hook) {
      disposeHooks.push(hook);
    }
  };

  const harness: FakePluginHarness = {
    rpc,
    backups,
    settings,
    kv,
    storageEpoch: 0,
    published,
    schedules,
    extraSkillRoots,
    extraInstructions,
    extraInstructionProviders,
    providers,
    ptyHarnesses,
    get registrations() {
      return { providerRegistrations: providers, agentTools };
    },
    mentionProviders,
    starters,
    projectTabAvailability,
    agentConfigurers,
    remoteEnvironment: {
      get provider() { return remoteEnvironmentState.provider; },
      get refreshCount() { return remoteEnvironmentState.refreshCount; },
      async resolve() {
        const provider = remoteEnvironmentState.provider;
        if (!provider) throw new Error('no remoteEnvironment provider registered');
        return provider();
      }
    },
    get cli() {
      return cliRegistration;
    },
    agentTools,
    registeredPersonas,
    registeredTeams,
    async evaluateDispatchAdmission(request) {
      const handler = dispatchAdmissionHandlers[0];
      return handler ? handler(request) : null;
    },
    async evaluateToolPolicy(request) {
      const handler = toolPolicyHandlers[0];
      return handler ? handler(request) : null;
    },
    httpRoutes,
    events,
    cliAgents: fakeCliAgents.harness,
    sdk: {
      stub(path, implementation) {
        sdkStubs.set(path, implementation as (...args: unknown[]) => unknown);
      },
      callsTo(path) {
        return sdkCalls.filter((call) => call.path === path).map((call) => call.args);
      }
    },
    get behavior() {
      return this;
    },
    get lifecycle() {
      return this;
    },
    get needsConfiguration() {
      return needsConfiguration;
    },
    setSettings(values) {
      for (const [key, value] of Object.entries(values)) {
        const descriptor = settings[key];
        if (!descriptor) throw new Error(`unknown setting ${key}`);
        if (descriptor.type === 'boolean' && value !== undefined && typeof value !== 'boolean') {
          throw new Error(`setting ${key} expected boolean`);
        }
        if (descriptor.type === 'number' && value !== undefined && typeof value !== 'number') {
          throw new Error(`setting ${key} expected number`);
        }
        if (descriptor.type !== 'boolean' && descriptor.type !== 'number' && value !== undefined && typeof value !== 'string') {
          throw new Error(`setting ${key} expected string`);
        }
      }
      settingValues = { ...settingValues, ...values };
      for (const listener of settingListeners) listener(settingValues);
    },
    async callRpc(name, args) {
      const handler = rpc.get(name);
      if (!handler) throw new Error(`unknown rpc ${name}`);
      return handler(args);
    },
    async emitThreadEvent(name, payload) {
      const thread = payload.thread;
      const event: import('../server.js').PluginThreadEvent = {
        id: `test-event-${Date.now()}`,
        schemaVersion: 1,
        sequence: 1,
        timestamp: Date.now(),
        name,
        threadId: thread?.id ?? '',
        ...(thread?.projectId ? { projectId: thread.projectId } : {}),
        ...(thread ? { thread } : {}),
        ...(payload.lastAssistantText !== undefined ? { lastAssistantText: payload.lastAssistantText } : {}),
        ...(payload.error !== undefined ? { error: payload.error } : {})
      };
      const errors: unknown[] = [];
      for (const record of events) {
        if (record.name !== name) continue;
        try {
          await record.handler(event);
        } catch (error) {
          errors.push(error);
        }
      }
      return { errors };
    },
    async runSchedule(name) {
      const jobs = typeof name === 'string'
        ? schedules.filter((row) => row.name === name)
        : schedules;
      if (typeof name === 'string' && jobs.length === 0) {
        throw new Error(`unknown schedule ${name}`);
      }
      for (const row of jobs) await row.job();
    },
    async runCli(argv, context) {
      if (!cliRegistration) throw new Error('no cli command registered');
      return enforcePluginCliOutputLimit(
        await cliRegistration.run(argv, {
          pluginId,
          argv,
          signal: new AbortController().signal,
          ...(context?.projectId ? { projectId: context.projectId } : {}),
          ...(context?.threadId ? { threadId: context.threadId } : {}),
          ...(context?.cwd ? { cwd: context.cwd } : {})
        })
      );
    },
    async callAgentTool(name, input, ctx) {
      const tool = agentTools.find((row) => row.name === name);
      if (!tool) throw new Error(`unknown agent tool ${name}`);
      const parsed = tool.parse(input);
      if (!parsed.ok) throw new Error(parsed.error);
      return tool.execute(parsed.value, {
        threadId: ctx?.threadId ?? 'thread-1',
        projectId: ctx?.projectId ?? 'project-1',
        signal: new AbortController().signal
      });
    },
    submitInteraction(value) {
      pendingInteraction?.resolve({ outcome: 'submitted', value: value as PluginInteractionResult extends { value: infer V } ? V : never, actor: 'human' } as PluginInteractionResult);
      pendingInteraction = null;
    },
    cancelInteraction() {
      pendingInteraction?.resolve({ outcome: 'cancelled', reason: 'user' });
      pendingInteraction = null;
    },
    approve(binding) {
      const token = `fake-approval-${++approvalSequence}`;
      approvals.set(token, approvalKey(binding));
      return token;
    },
    async reload(factory) {
      try {
        await factory(api);
      } catch {
        /* keep current host */
      }
    },
    sshConnections,
    async dispose() {
      stale = true;
      connectionLifetime.abort();
      sshConnections.provider = null;
      for (const hook of [...disposeHooks].reverse()) {
        try {
          await hook();
        } catch {
          /* isolated */
        }
      }
    }
  };

  return { zcc: api, bb: api, harness };
}
