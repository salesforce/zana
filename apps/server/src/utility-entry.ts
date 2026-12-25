import { prepareThreadReads } from './services/threads/thread-reads.js';
import { desktopHostEnrollment } from './desktop-host-enrollment.js';
import { presentAppConfig } from './http/public-app-url.js';
import { discoverProjectCli } from './services/launch/cli-discovery.js';
import { createProductCliCallbackAuthority } from './services/launch/cli-callback-authority.js';
import { projectFeed } from './services/feed/project-feed.js';
import { llmCodexOperation } from './services/prompts/codex-prompts.js';
import { readProjectCatalogs } from './services/projects/project-catalogs.js';
import { invokeHostLibraryTool } from './services/threads/host-library-tools.js';
import { libraryDocumentOperation } from './services/library/library-documents.js';
import { forwardRuntimeProductEvent } from './runtime-product-events.js';
import { dispatchRuntimeMessage } from './runtime-request-boundary.js';
import { projectMetadataRecords } from './services/projects/project-metadata-records.js';
import { readProjectHistory } from './services/projects/project-history.js';
import type { ProductHttpContext } from './http/product-context.js';
import { installRuntimeLog } from '@zana-ai/zcc-process-utils';
import { startStaticHost } from './static-host.js';
import { createRuntimeDiagnostics, diagnosticRuntimeLabel } from './services/diagnostics/runtime-stalls.js';
import { toBrowserProjectSummaries } from './browser-bootstrap.js';
import { createProductHttpContext } from './http/product-context.js';
import { consumePeerBootKey } from './services/peers/protected-key.js';
import type { ProductHub } from './http/product-hub.js';
import { DEFAULT_DEV_APP_PORT, serverPortFromEnv } from './http/ports.js';
import { SERVER_RUNTIME_PROTOCOL_VERSION, type ServerRuntimeInbound } from '@zana-ai/zcc-contracts/runtime';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTeamOpsViaControl } from './http/team-ops-via-control.js';
import { createCliAgentOpsViaControl, retainProductServerCredential } from './http/cli-agent-ops.js';
import { createProjectStore, type ProjectStore } from './project-store.js';
import { createProjectSettingsStore, type ProjectSettingsStore } from './project-settings-store.js';
import { NamedCheckScopeSchema, NamedChecksSchema } from '@zana-ai/zcc-contracts/project-settings';
import { createTerminalExecutionService, type TerminalExecutionService } from './terminal-execution-service.js';
import { TerminalSessionService } from './terminal-session-service.js';
import { createRuntimeDatabase, type TerminalSessionRepository } from './runtime-database.js';
import { createTerminalLaunchAuthority } from './terminal-launch-authority.js';
import { createModernTeamLaunchConfigSource, pushedRuntimeAppConfig } from './services/agents/modern-team-launch-config.js';
import { createRuntimeMcpConfig } from './services/agents/runtime-mcp-config.js';
import { sendConversationTurn } from './services/threads/conversation-lifecycle.js';
import { ThreadCreateError } from './http/thread-create.js';
import { isThreadLiveInProject } from './services/agents/thread-liveness.js';
import { getConversationThread } from '@zana-ai/zcc-db';
import { activateSquadMemberConversation, completeSquadMemberDelivery, createSquadMemberConversation, decideSquadCommand, deliverSquadMemberConversation, isSquadMemberThread, preflightSquadRuntime, resolveSquadMember, resumeSquadMemberConversation, retainSquadMemberConversation, squadMemberStatus, stopSquadMemberConversation } from './services/threads/squad-member-runtime.js';
import type { ZccDatabase } from '@zana-ai/zcc-db';
import type { PluginService } from './plugins/plugin-service.js';
import { decideMainOwnedToolPolicy } from './plugins/native-tool-policy.js';
import { admitMainOwnedDispatch } from './plugins/dispatch-admission.js';
import { emitMainOwnedPtyLifecycle } from './plugins/pty-session-events.js';
import { emitMainOwnedToolSettled } from './plugins/tool-settled.js';
import { resolveMainOwnedPtyInstructions } from './plugins/pty-session-instructions.js';
import { callMainOwnedPtyTool, listMainOwnedPtyTools } from './plugins/pty-session-tools.js';
import { createMenubarThreadSource } from './services/threads/menubar-thread-source.js';
import { hasLocalThreadWork } from './services/threads/local-thread-work.js';
import { holdThreadProviderStartup } from './services/threads/thread-provider-catalog.js';
import {
  bundledPluginsRootFromDataDir,
  createAttachedProductPluginService,
  pluginAssetRootFromService,
  startAttachedProductPluginService,
  toPluginAppSnapshot
} from './http/product-plugins.js';

interface ParentPortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const utilityParentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (!utilityParentPort) throw new Error('server utility entry requires an Electron utility process');
const parentPort: ParentPortLike = utilityParentPort;
// Legacy/dev launchers may still supply it via env; the desktop sends it in the start message instead.
let uiSendSecret = process.env.ZCC_PRODUCT_SERVER_CREDENTIAL;
retainProductServerCredential(uiSendSecret);
delete process.env.ZCC_PRODUCT_SERVER_CREDENTIAL;
const peerKeyProvider = consumePeerBootKey();

let close: (() => Promise<void>) | null = null;
let localServerUrl: string | null = null;
let version = '';
let terminalExecution: TerminalExecutionService | null = null;
let terminalSessions: TerminalSessionService | null = null;
let terminalLaunchAuthority: ReturnType<typeof createTerminalLaunchAuthority> | null = null;
let runtimeDatabase: TerminalSessionRepository | null = null;
let projects: ProjectStore | null = null;
let productHub: ProductHub | null = null;
let productContext: ProductHttpContext | null = null;
let projectSettings: ProjectSettingsStore | null = null;
let hostConnectionRenewal: NodeJS.Timeout | null = null;
let plugins: PluginService | null = null;
// Electron-main's loopback MCP base URL + gate, pushed post-boot (mcp-ready).
// Read lazily by the Modern team-launch forwarder each tool call.
const runtimeMcpConfig = createRuntimeMcpConfig();
// Captured from the product context at start so the `thread-live` liveness probe
// can read the conversation-thread store (main asks before honoring a loopback
// launch_team from a Modern/ACP thread).
let threadDb: ZccDatabase | null = null;
let menubarThreads: ReturnType<typeof createMenubarThreadSource> | null = null;
let disposeMenubarThreadHints: (() => void) | null = null;
let menubarThreadHintTimer: NodeJS.Timeout | null = null;
let localProductHostId: string | null = null;
let hintThreadActivity: (() => void) | null = null;
// One process-wide monitor; started once the runtime log is installed so stalls land in server.log.
const diagnostics = createRuntimeDiagnostics();
parentPort.on('message', ({ data }) => {
  const end = diagnostics.track(diagnosticRuntimeLabel(data));
  void dispatchRuntimeMessage(data, reply => parentPort.postMessage(reply), handleRuntimeMessage).finally(end);
});

async function handleRuntimeMessage(message: ServerRuntimeInbound): Promise<void> {
  if (message.type === 'start' && message.rendererRoot && !close) {
    let releaseProviderStartup: (() => void) | null = null;
    try {
      if (message.productServerCredential) {
        uiSendSecret = message.productServerCredential;
        retainProductServerCredential(uiSendSecret);
      }
      installRuntimeLog(message.dataDir, 'server', import.meta.url);
      diagnostics.start();
      version = message.version ?? '';
      projects = createProjectStore({
        projectsFile: join(message.dataDir, 'projects.json'),
        remotePlaceholderRoot: join(message.dataDir, 'remote-projects')
      });
      projectSettings = createProjectSettingsStore({
        projectSettingsFile: join(message.dataDir, 'project-settings.json')
      });
      const preferredPort = serverPortFromEnv();
      await prepareThreadReads(message.dataDir);
      const product = createProductHttpContext({
        dataDir: message.dataDir,
        uiSendSecret,
        peerKeyProvider,
        origins: { serverPort: preferredPort, devAppPort: DEFAULT_DEV_APP_PORT },
        onLibraryChanged: () => parentPort.postMessage({ type: 'library-changed', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION }),
        onProjectsChanged: () => parentPort.postMessage({ type: 'projects-changed', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION }),
        projects: projects ?? undefined,
        projectSettings: projectSettings ?? undefined
      });
      productHub = product.hub;
      productContext = product;
      product.teamOps = createTeamOpsViaControl(message.dataDir);
      product.cliAgentOps = createCliAgentOpsViaControl(message.dataDir);
      product.cliCallbacks = createProductCliCallbackAuthority(product, () => runtimeMcpConfig.get().mcpBaseUrl ?? null);
      threadDb = product.db;
      menubarThreads = createMenubarThreadSource({
        db: product.db,
        projects,
        hub: product.hub,
        viewContext: product
      });
      const hintThreadsChanged = () => {
        // Leading bounded coalescing: steady streaming must not starve lease progress.
        if (menubarThreadHintTimer) return;
        menubarThreadHintTimer = setTimeout(() => {
          menubarThreadHintTimer = null;
          parentPort.postMessage({
            type: 'menubar-threads-changed',
            protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
            localThreadsWorking: localProductHostId !== null && hasLocalThreadWork(product.db, localProductHostId)
          });
        }, 100);
      };
      const disposeStatusHints = product.hub.subscribe('threads:updated', hintThreadsChanged);
      const disposeProgressHints = product.hub.subscribe('threads:event', hintThreadsChanged);
      disposeMenubarThreadHints = () => { disposeStatusHints(); disposeProgressHints(); };
      hintThreadActivity = hintThreadsChanged;
      // Restore power state even when threads were already running at startup.
      hintThreadsChanged();
      plugins = createAttachedProductPluginService(product, {
        bundledRoot: bundledPluginsRootFromDataDir(message.dataDir, message.bundledPluginsRoot),
        hostAgentToolSource: createModernTeamLaunchConfigSource({
          getMcpBaseUrl: () => runtimeMcpConfig.get().mcpBaseUrl,
          resolveMember: (threadId, projectId) => resolveSquadMember(product, threadId, projectId),
          isMemberThread: (threadId) => isSquadMemberThread(product, threadId),
          getAppConfig: () => pushedRuntimeAppConfig(runtimeMcpConfig.get())
        }),
        onAgentCapabilitiesChanged: (contributors) => {
          parentPort.postMessage({
            type: 'plugin-capabilities',
            protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
            contributors
          });
        },
        onAppsChanged: (apps) => {
          parentPort.postMessage({
            type: 'plugin-apps-changed',
            protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
            apps: apps.map(toPluginAppSnapshot)
          });
        }
      });
      // The daemon can reconnect once the host listens, before plugins start.
      releaseProviderStartup = holdThreadProviderStartup();
      const host = await startStaticHost({
        rootDir: message.rendererRoot,
        port: preferredPort,
        browserBootstrap: () => ({
          appVersion: version,
          // A browser never needs filesystem paths to render this landing view.
          projects: toBrowserProjectSummaries(projects?.list() ?? [])
        }),
        pluginAssetRoot: (pluginId, assetPath) => pluginAssetRootFromService(plugins ?? undefined, pluginId, assetPath),
        product,
        diagnostics
      });
      close = host.close;
      localServerUrl = host.url;
      terminalExecution = createTerminalExecutionService({
        hostUrl: message.hostUrl,
        token: message.hostToken,
        signingKey: message.hostSigningKey,
        binding: {
          hostId: message.hostBinding.hostId,
          instanceId: message.hostBinding.instanceId,
          hostConnectionId: randomUUID()
        }
      });
      runtimeDatabase = createRuntimeDatabase(join(message.dataDir, 'runtime.sqlite'));
      terminalSessions = new TerminalSessionService(terminalExecution, runtimeDatabase);
      terminalLaunchAuthority = createTerminalLaunchAuthority({
        projects,
        binding: terminalExecution.binding,
        getSession: (sessionId) => terminalSessions!.get(sessionId),
        execute: (command) => terminalSessions!.execute(command)
      });
      await terminalSessions.refreshHostConnection();
      hostConnectionRenewal = setInterval(() => {
        void terminalSessions?.refreshHostConnection().catch(() => {
          // The lease expires naturally if the paired host is unavailable; no
          // stale events can regain authority without a fresh signed handshake.
        });
      }, 10_000);
      parentPort.postMessage({ type: 'ready', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, url: host.url });
      runtimeMcpConfig.started();
      void startAttachedProductPluginService(product, plugins).catch((error) => {
        console.error('[plugins] background startup failed:', error instanceof Error ? error.message : error);
      }).finally(releaseProviderStartup);
    } catch (error) {
      releaseProviderStartup?.();
      diagnostics.stop();
      if (hostConnectionRenewal) {
        clearInterval(hostConnectionRenewal);
        hostConnectionRenewal = null;
      }
      runtimeDatabase?.close();
      runtimeDatabase = null;
      await close?.();
      close = null;
      productContext?.dispose();
      peerKeyProvider.dispose();
      parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, message: error instanceof Error ? error.message : String(error) });
    }
  }
  if (message.type === 'local-host') {
    localProductHostId = message.hostId;
    hintThreadActivity?.();
    return;
  }
  if (message.type === 'mcp-ready') {
    const next = {
      mcpBaseUrl: message.mcpBaseUrl,
      teamLaunchEnabled: message.teamLaunchEnabled,
      teamJobLaunchEnabled: message.teamJobLaunchEnabled === true
    };
    runtimeMcpConfig.receive(next, close !== null);
    return;
  }
  if (message.type === 'request') {
    if (Date.parse(message.deadlineAt) <= Date.now()) {
      parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'server runtime request expired' });
      return;
    }
    if (message.operation === 'desktop-host-enrollment') {
      if (!productContext || !localServerUrl) throw new Error('Desktop server is unavailable');
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id,
        value: desktopHostEnrollment(productContext, localServerUrl) });
      return;
    }
    if (message.operation === 'host-enroll-token') {
      // Private Electron parent channel only: the enroll token is never served over HTTP or written for same-user readers.
      if (!productContext) throw new Error('Desktop server is unavailable');
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: productContext.enrollToken });
      return;
    }
    if (message.operation === 'app-version') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: version });
    }
    if (message.operation === 'library-agent') {
      if (!productContext) throw new Error('Library runtime is unavailable');
      const { action, projectId, sessionId, ...input } = message.request;
      const value = await invokeHostLibraryTool(productContext, { name: `library_${action}`, projectId, threadId: sessionId, input }, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'library-document') {
      if (!productContext) throw new Error('Library runtime is unavailable');
      const value = await libraryDocumentOperation(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'project-catalogs') {
      if (!productContext) throw new Error('Project catalogue runtime is unavailable');
      const value = await readProjectCatalogs(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'project-feed') {
      if (!productContext) throw new Error('Activity feed runtime is unavailable');
      const value = await projectFeed(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'llm-codex') {
      if (!productContext) throw new Error('Codex prompt runtime is unavailable');
      const value = await llmCodexOperation(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'cli-discovery') {
      if (!productContext) throw new Error('CLI discovery runtime is unavailable');
      const value = await discoverProjectCli(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'cli-callback-grant') {
      const authority = productContext?.cliCallbacks;
      if (!authority) throw new Error('CLI callback runtime is unavailable');
      if (message.request.action === 'register') authority.register(message.request.grant);
      else authority.revoke(message.request.sessionId);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: { ok: true } });
    }
    if (message.operation === 'project-history') {
      if (!productContext) throw new Error('Project history runtime is unavailable');
      const value = await readProjectHistory(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'project-metadata') {
      if (!productContext) throw new Error('Project metadata runtime is unavailable');
      const value = await projectMetadataRecords(productContext, message.request, Date.parse(message.deadlineAt));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'thread-live') {
      // Live owner = non-archived thread still usable in the asserted project.
      // Idle is rest between turns, not death. Any lookup miss / mismatch /
      // error ⇒ false (never throw). Cohort verbs stay pty-only.
      let live = false;
      try {
        const row = threadDb ? getConversationThread(threadDb, message.threadId) : null;
        live = isThreadLiveInProject(row, message.projectId);
      } catch {
        live = false;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: live });
    }
    if (message.operation === 'squad-runtime-preflight') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await preflightSquadRuntime(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-create') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await createSquadMemberConversation(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-activate') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await activateSquadMemberConversation(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-deliver') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await deliverSquadMemberConversation(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-delivery-complete') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = completeSquadMemberDelivery(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-command-decision') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await decideSquadCommand(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-status') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = squadMemberStatus(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-resume') {
      if (!productContext) throw new Error('squad member runtime is unavailable');
      const value = await resumeSquadMemberConversation(productContext, message.request);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-retain') {
      const value = productContext
        ? await retainSquadMemberConversation(productContext, message.request)
        : false;
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'squad-member-stop') {
      const value = productContext
        ? await stopSquadMemberConversation(productContext, message.request)
        : false;
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'thread-queue-turn') {
      // Never throws and always posts a result: the caller is a loopback
      // notifier that must not hang on a dead or full thread.
      let value: { ok: boolean; queued?: boolean; reason?: string };
      try {
        const row = threadDb ? getConversationThread(threadDb, message.threadId) : null;
        if (!productContext || !isThreadLiveInProject(row, message.projectId)) {
          value = { ok: false, reason: 'not-live' };
        } else {
          const queued = row?.status === 'active' || row?.status === 'starting';
          await sendConversationTurn(productContext, message.threadId, [{ type: 'text', text: message.text, mentions: [] }], 'queue-if-active');
          value = { ok: true, queued };
        }
      } catch (error) {
        value = { ok: false, reason: error instanceof ThreadCreateError ? error.code : 'error' };
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'menubar-threads-list') {
      const agents = menubarThreads?.list(message.limit) ?? [];
      parentPort.postMessage({
        type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id,
        value: {
          agents,
          needsYou: agents.filter((agent) => agent.state === 'blocked').length,
          working: agents.filter((agent) => agent.state === 'working').length
        }
      });
    }
    if (message.operation === 'menubar-thread-open') {
      parentPort.postMessage({
        type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id,
        value: menubarThreads?.open(message.threadId, message.projectId) ?? { ok: false, reason: 'thread service unavailable' }
      });
    }
    if (message.operation === 'projects-list') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: projects?.list() ?? [] });
    }
    if (message.operation === 'projects-add') {
      if (!projects) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project storage is unavailable' });
        return;
      }
      const added = await projects.add(message.path);
      productHub?.emit('projects:changed', projects.list());
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: added });
    }
    if (message.operation === 'projects-update') {
      if (!projects) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project storage is unavailable' });
        return;
      }
      const updated = await projects.update(message.projectId, message.patch);
      // The renderer subscribes over product HTTP even when the mutation arrived via IPC.
      if (updated) productHub?.emit('projects:changed', projects.list());
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: updated });
    }
    if (message.operation === 'projects-reorder') {
      if (!projects) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project storage is unavailable' });
        return;
      }
      const reordered = await projects.reorder(message.orderedIds);
      productHub?.emit('projects:changed', projects.list());
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: reordered });
    }
    if (message.operation === 'projects-touch') {
      if (!projects) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project storage is unavailable' });
        return;
      }
      const touched = await projects.touch(message.projectId);
      if (touched) productHub?.emit('projects:changed', projects.list());
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: touched });
    }
    if (message.operation === 'projects-remove') {
      if (!projects || !projectSettings) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project storage is unavailable' });
        return;
      }
      // Preserve legacy ordering: a settings-cleanup failure can leave an
      // orphaned row, but never a live project without its launch settings.
      const removed = await projects.remove(message.projectId);
      await projectSettings.remove(message.projectId);
      if (removed) productHub?.emit('projects:changed', projects.list());
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: removed });
    }
    if (message.operation === 'project-settings-get') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: projectSettings?.get(message.projectId) ?? {} });
    }
    if (message.operation === 'named-checks-get' || message.operation === 'named-checks-set') {
      if (!projectSettings) throw new Error('named checks storage is unavailable');
      const scope = NamedCheckScopeSchema.parse(message.scope);
      if (scope.kind === 'project' && !projects?.list().some(project => project.id === scope.projectId)) {
        throw new Error('named checks project is not registered');
      }
      const value = message.operation === 'named-checks-set'
        ? await projectSettings.setNamedChecks(scope, NamedChecksSchema.parse(message.checks))
        : projectSettings.getNamedChecks(scope);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'project-settings-set') {
      if (!projectSettings) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'project settings storage is unavailable' });
        return;
      }
      const value = await projectSettings.set(message.projectId, message.patch);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
      parentPort.postMessage({ type: 'project-settings-changed', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, projectId: message.projectId });
    }
    if (message.operation === 'terminal-execute') {
      if (!message.command || !terminalLaunchAuthority) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'terminal execution is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await terminalLaunchAuthority.execute(message.command) });
    }
    if (message.operation === 'product-event') {
      if (message.channel === 'config:onChanged' || message.channel === 'product:reset') {
        // Read the owner's config; the forwarded renderer snapshot is advisory.
        await productContext?.plugins?.refreshSafeMode();
        await productContext?.plugins?.refreshDevelopmentMode();
        await productContext?.plugins?.refreshLegacyEnv();
        if (productContext) productHub?.emit('config:changed', presentAppConfig(productContext.config.getConfig()));
      }
      if (productHub) forwardRuntimeProductEvent(productHub, message.channel, message.args, (headSeq, pairs) => productContext?.cliAgentState.seed(headSeq, pairs));
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: true });
    }
    if (message.operation === 'terminal-record') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: terminalSessions?.record(message.event) ?? false });
    }
    if (message.operation === 'terminal-events-since') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: terminalSessions?.eventsSince(message.sessionId, message.afterSequence) ?? []
      });
    }
    if (message.operation === 'plugins-list') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: plugins?.list() ?? [] });
    }
    if (message.operation === 'plugin-packs-list' || message.operation === 'plugin-packs-installed' ||
        message.operation === 'plugin-packs-plan' || message.operation === 'plugin-packs-install' ||
        message.operation === 'plugin-packs-forget') {
      if (!plugins) throw new Error('plugin host is unavailable');
      const packs = plugins.pluginPacks;
      const value = message.operation === 'plugin-packs-list' ? packs.list()
        : message.operation === 'plugin-packs-installed' ? packs.listInstalled()
        : message.operation === 'plugin-packs-plan' ? await packs.plan(message.identity)
        : message.operation === 'plugin-packs-install' ? await packs.install(message.request)
        : await packs.forget(message.identity);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value });
    }
    if (message.operation === 'plugins-install') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.install(message.source) });
    }
    if (message.operation === 'plugins-enable') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.enable(message.pluginId) });
    }
    if (message.operation === 'plugins-disable') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.disable(message.pluginId) });
    }
    if (message.operation === 'plugins-remove') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      await plugins.remove(message.pluginId);
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: { ok: true } });
    }
    if (message.operation === 'plugins-repair') {
      if (!plugins) throw new Error('plugin host is unavailable');
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id,
        value: await plugins.repair(message.pluginId, message.path) });
    }
    if (message.operation === 'plugins-reload') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.reload(message.pluginId) });
    }
    if (message.operation === 'plugins-logs') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await plugins.readLogs(message.pluginId, message.n)
      });
    }
    if (message.operation === 'plugins-snapshot') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: (plugins?.snapshot() ?? []).map(toPluginAppSnapshot)
      });
    }
    if (message.operation === 'plugins-search') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.searchCatalog(message.query ?? '') });
    }
    if (message.operation === 'plugins-outdated') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.checkUpdates() });
    }
    if (message.operation === 'plugins-update-all') {
      if (!plugins) throw new Error('plugin host is unavailable');
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.applyAllUpdates() });
    }
    if (message.operation === 'plugins-update') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.applyUpdate(message.pluginId) });
    }
    if (message.operation === 'plugins-call-rpc') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await plugins.callRpc(message.pluginId, message.method, message.args)
      });
    }
    if (message.operation === 'plugins-settings-get') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: plugins.getSettings(message.pluginId)
      });
    }
    if (message.operation === 'plugins-settings-set') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      const values: Record<string, string | number | boolean | undefined> = {};
      for (const [key, value] of Object.entries(message.values ?? {})) {
        values[key] = value === null ? undefined : value;
      }
      await plugins.setSettings(message.pluginId, values);
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: plugins.getSettings(message.pluginId)
      });
    }
    if (message.operation === 'marketplace-list') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: plugins?.listMarketplaces() ?? [] });
    }
    if (message.operation === 'marketplace-add') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.addMarketplace(message.url) });
    }
    if (message.operation === 'marketplace-refresh') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.refreshMarketplace(message.url) });
    }
    if (message.operation === 'marketplace-remove') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: await plugins.removeMarketplace(message.url) });
    }
    if (message.operation === 'plugins-cli-contributions') {
      parentPort.postMessage({ type: 'result', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, value: plugins?.cliContributions() ?? [] });
    }
    if (message.operation === 'plugins-tool-policy') {
      // `ctx.plugins` (not `plugins`): set when the service is created and
      // cleared by its wrapped stop(), so a call before either side denies.
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await decideMainOwnedToolPolicy(productContext?.plugins, message.request)
      });
    }
    if (message.operation === 'plugins-tool-settled') {
      // OBL-011: observational; the reply only says whether a plugin service took it.
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: emitMainOwnedToolSettled(productContext?.plugins, message.request)
      });
    }
    if (message.operation === 'plugins-dispatch-admission') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await admitMainOwnedDispatch(productContext ?? undefined, message.request)
      });
    }
    if (message.operation === 'plugins-pty-lifecycle-event') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: emitMainOwnedPtyLifecycle(productContext ?? undefined, message.request)
      });
    }
    if (message.operation === 'plugins-pty-session-instructions') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await resolveMainOwnedPtyInstructions(productContext?.plugins, message.request)
      });
    }
    if (message.operation === 'plugins-pty-session-tools') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await listMainOwnedPtyTools(productContext?.plugins, message.request)
      });
    }
    if (message.operation === 'plugins-pty-session-tool-call') {
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await callMainOwnedPtyTool(productContext?.plugins, message.request)
      });
    }
    if (message.operation === 'plugins-tool-policy-inventory') {
      // Pre-spawn readiness (OBL-018). No plugin service yet, or stopped, reads
      // as not-ready with an empty `required`, so main treats the veto as not
      // demanded rather than refusing a launch during startup.
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: productContext?.plugins
          ? await productContext.plugins.toolPolicyReadiness()
          : { ready: false, required: [], reason: 'plugin service is unavailable' }
      });
    }
    if (message.operation === 'plugins-cli-run') {
      if (!plugins) {
        parentPort.postMessage({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: message.id, message: 'plugin host is unavailable' });
        return;
      }
      parentPort.postMessage({
        type: 'result',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: message.id,
        value: await plugins.runCliCommand(message.pluginId, message.argv ?? [], {
          ...(typeof message.projectId === 'string' ? { projectId: message.projectId } : {}),
          ...(typeof message.threadId === 'string' ? { threadId: message.threadId } : {}),
          ...(typeof message.cwd === 'string' ? { cwd: message.cwd } : {})
        })
      });
    }
  }
  if (message.type === 'stop') {
    hintThreadActivity = null;
    localProductHostId = null;
    disposeMenubarThreadHints?.();
    disposeMenubarThreadHints = null;
    if (menubarThreadHintTimer) clearTimeout(menubarThreadHintTimer);
    menubarThreadHintTimer = null;
    if (hostConnectionRenewal) clearInterval(hostConnectionRenewal);
    diagnostics.stop();
    plugins?.stop();
    await close?.();
    peerKeyProvider.dispose();
    runtimeDatabase?.close();
    parentPort.postMessage({ type: 'stopped', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION });
    process.exit(0);
  }
}
