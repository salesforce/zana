import { ProjectCatalogue } from './project-catalogue.js';
import { HostPreviewTunnel } from './preview-tunnel.js';
import { randomUUID } from 'node:crypto';
import {
  HOST_RPC_PROTOCOL_VERSION,
  HostEventBatchMessageSchema,
  HostRpcRequestMessageSchema,
  type HostEventEnvelope
} from '@zana-ai/zcc-contracts/host-rpc';
import { createEventSink, type EventSink } from './event-sink.js';
import { createEventDelivery } from './event-delivery.js';
import { PluginHostManager } from './plugin-host-manager.js';
import { hostFsWatcher } from './workspace-fs-watch.js';
import { createCommandRuntime, type CommandRuntime } from './command-dispatch.js';
import { MachineEnvironment } from './machine-environment.js';
import { SavedMachineEnvironment } from './saved-machine-environment.js';
import { handleHostRpcRequest } from './command-router.js';
import { loadHostAppConfig, resolveZccDataDir } from './host-config.js';
import { e2eIdleReapOverrides } from './e2e-idle-reap.js';
import { createRuntimeManager, type ThreadRuntimeAdapter } from './runtime-manager.js';
import { createEnrolledPty, type EnrolledPty } from './enrolled-pty.js';
import { createInteractiveRequestHttpClient } from './interactive-request-client.js';
import { createPluginToolCallHttpClient } from './plugin-tool-call-client.js';
import { createNativeToolPolicyHttpClient, createNativeToolSettledHttpClient } from './native-tool-policy-client.js';
import { createPluginHostArtifactHttpClient } from './plugin-host-artifact-client.js';
import {
  InteractiveRequestRegistry,
  InteractiveRequestRegistryError
} from './interactive-request-registry.js';
import { createHostServerSocket } from './server-socket.js';
import { connectHostFetch } from './connect-access.js';
import { createStoredLocalPeerAppResolver, type LocalPeerAppResolver } from './peer-forward.js';
import { PeerControlForwarder } from './peer-control.js';
import {
  startDesktopBrowserBroker,
  type DesktopBrowserBroker
} from './desktop-browser-broker.js';

// Pairing URLs keep `/t/<session>` via joinServerWsUrl (not a leading-slash new URL).

export interface EnrolledHostConnection {
  runtime: CommandRuntime;
  sink: EventSink;
  /** Resolves after plugin reconciliation and the server readiness acknowledgement. */
  ready: Promise<void>;
  close(): Promise<void>;
}

export function startEnrolledHostConnection(options: {
  serverUrl: string;
  connectCredential?: string;
  hostId: string;
  hostKey: string;
  /** Set from host-owned enrollment metadata, never an incoming RPC field. */
  enrollmentCapability?: 'execution' | 'peer.forward';
  instanceId?: string;
  runtime?: CommandRuntime;
  dataDir?: string;
  /** Local app authority, independent of the enrollment server and its daemon data dir. */
  localPeerAppDataDir?: string;
  localProjectDataDir?: string;
  /** Introduced link: the server must identify as this app or the connection closes before any registration. */
  expectedRemoteInstanceId?: string;
  resolveLocalPeerApp?: LocalPeerAppResolver;
  keepRetryingStartup?: boolean;
  onSocketClose?: (code: number) => void;
  onConnectionChange?: (connected: boolean) => void;
}): EnrolledHostConnection {
  const instanceId = options.instanceId ?? randomUUID();
  const fetchFn = connectHostFetch(options.serverUrl, options.connectCredential);
  let enrollmentCapability = options.enrollmentCapability ?? 'execution';
  const peerControl = new PeerControlForwarder({ localAppDataDir: options.localPeerAppDataDir,
    hostId: options.hostId, hostKey: options.hostKey, expectedRemoteId: options.expectedRemoteInstanceId });

  let socket: ReturnType<typeof createHostServerSocket> | undefined;
  let closed = false;
  let connectionGeneration = 0;
  let stopTask: Promise<void> | undefined;
  const delivery = createEventDelivery({
    onTimeout: () => socket?.reconnect('event-ack-timeout'),
    onRejected: reasons => console.error('[host-events] Server rejected events:', reasons.join(', '))
  });

  let adapter: ThreadRuntimeAdapter | null = null;
  let enrolledPty: EnrolledPty | null = null;
  let desktopBrowserBroker: DesktopBrowserBroker | null = null;
  // Server-pushed environment lives in this process only; it is dropped whenever the session ends.
  let machineEnvironment: MachineEnvironment | undefined = options.runtime?.machineEnvironment;
  let savedEnvironment: SavedMachineEnvironment | undefined = options.runtime?.savedEnvironment;
  const sink: EventSink = createEventSink({
    isSessionOpen: () => socket?.connected === true,
    onPressure: paused => enrolledPty?.setOutputPaused(paused),
    onTerminalOverflow: id => enrolledPty?.stopOverflowedTerminal(id),
    onOverflow: (error) => {
      console.error('[host-events]', error.message);
      void stopConnection().catch(() => undefined);
    },
    postEvents: async (events, batchId) => {
      const current = socket;
      if (!current?.connected) throw new Error('host session is not open');
      return delivery.send(batchId, events.length, () => {
        if (!current.send(JSON.stringify(HostEventBatchMessageSchema.parse({
          type: 'host.event',
          protocolVersion: HOST_RPC_PROTOCOL_VERSION,
          hostId: options.hostId,
          instanceId,
          batchId,
          events
        })))) throw new Error('host session is not open');
      });
    }
  });

  const interactiveClient = createInteractiveRequestHttpClient({
    fetchFn,
    serverUrl: options.serverUrl,
    hostId: options.hostId,
    hostKey: options.hostKey,
    sessionId: instanceId
  });
  const pluginToolCalls = createPluginToolCallHttpClient({
    fetchFn,
    serverUrl: options.serverUrl,
    hostId: options.hostId,
    hostKey: options.hostKey,
    sessionId: instanceId
  });
  const nativeToolPolicy = createNativeToolPolicyHttpClient({
    fetchFn, serverUrl: options.serverUrl, hostId: options.hostId,
    hostKey: options.hostKey, sessionId: instanceId
  });
  const nativeToolSettled = createNativeToolSettledHttpClient({
    fetchFn, serverUrl: options.serverUrl, hostId: options.hostId,
    hostKey: options.hostKey, sessionId: instanceId
  });
  const pluginHostArtifacts = createPluginHostArtifactHttpClient({
    fetchFn,
    serverUrl: options.serverUrl,
    hostId: options.hostId,
    hostKey: options.hostKey
  });
  const pluginHosts = new PluginHostManager({
    dataDir: options.dataDir ?? resolveZccDataDir(),
    fetchArtifact: args => pluginHostArtifacts.fetch(args),
    logger: { debug() {}, info(meta, message) { console.info(message, meta); }, warn(meta, message) { console.warn(message, meta); } },
    hostWatcher: hostFsWatcher(),
    onWorkerExit: payload => sink.emit({ kind: 'plugin.host.worker-exited', payload }),
    onSignal: payload => sink.emit({ kind: 'plugin.host.signal', payload })
  });
  const interactiveRequests = new InteractiveRequestRegistry({
    registerRequest: (request) => interactiveClient.registerRequest(request),
    onRegistrationFailure: ({ error, request }) => {
      void interactiveClient.interruptRequests({
        providerId: request.providerId,
        threadIds: [request.threadId],
        reason: `Failed to register interactive request while provider was waiting: ${error.message}`
      });
    }
  });
  const runtime = options.runtime ?? (() => {
    const loadConfig = () => loadHostAppConfig(options.dataDir);
    adapter = createRuntimeManager({
      getEnvironmentRevision: () => savedEnvironment?.revision,
      ...e2eIdleReapOverrides(),
      emit: (event) => sink.emit(event),
      dataDir: options.dataDir,
      loadConfig,
      getRemoteDefaultPath: () => loadConfig().remoteDefaultPath,
      onInteractiveRequest: async (request) => {
        try {
          return await interactiveRequests.registerAndWait(request);
        } catch (error) {
          if (
            error instanceof InteractiveRequestRegistryError
            && error.code === 'interactive_request_rejected'
          ) {
            throw error;
          }
          throw error;
        }
      },
      onPluginToolCall: (request) => pluginToolCalls.invoke(request),
      onNativeToolDecision: async (request, signal) => {
        if (closed || !socket?.connected) return { action: 'deny', reason: 'host session is not connected' };
        const generation = connectionGeneration;
        await sink.flush();
        if (signal.aborted || closed || !socket?.connected || generation !== connectionGeneration) {
          return { action: 'deny', reason: 'host session ended' };
        }
        const decision = await nativeToolPolicy(request, signal);
        return signal.aborted || closed || !socket?.connected || generation !== connectionGeneration
          ? { action: 'deny', reason: 'host session ended' } : decision;
      },
      onNativeToolSettled: (event) => {
        if (closed || !socket?.connected) return;
        nativeToolSettled(event);
      },
      fetchPluginHostArtifact: (args) => pluginHostArtifacts.fetch(args),
      onProcessExit: (info) => {
        const threadIds = info.threads.map((thread) => thread.threadId);
        if (threadIds.length === 0) return;
        const reason = `Provider "${info.providerId}" exited while awaiting user interaction`;
        interactiveRequests.interruptThreads({
          providerId: info.providerId,
          threadIds,
          reason
        });
        void interactiveClient.interruptRequests({
          providerId: info.providerId,
          threadIds,
          reason
        });
      }
    });
    enrolledPty = createEnrolledPty({
      emit: (event) => runtime.emit(event)
    });
    machineEnvironment = new MachineEnvironment();
    savedEnvironment = new SavedMachineEnvironment(options.dataDir ?? resolveZccDataDir());
    return createCommandRuntime({
      dataDir: options.dataDir,
      resolveLocalPeerApp: options.resolveLocalPeerApp ?? (options.localPeerAppDataDir
        ? createStoredLocalPeerAppResolver(options.localPeerAppDataDir)
        : undefined),
      pluginHosts,
      machineEnvironment,
      savedEnvironment,
      emit: (event) => sink.emit(event),
      loadConfig,
      startWork: (input) => adapter!.startWork(input),
      submitTurn: (input) => adapter!.submitTurn(input),
      resumeWork: (input) => adapter!.resumeWork(input),
      resizeWork: (input) => adapter!.resizeWork(input),
      writeWork: (input) => adapter!.writeWork(input),
      stopWork: (input) => adapter!.stopWork(input),
      cancelPlan: async (input) => {
        const cancelled = await adapter!.cancelPlan?.(input) ?? false;
        await sink.flush();
        return cancelled;
      },
      stopBackgroundTask: async (input) => {
        const stopped = await adapter!.stopBackgroundTask?.(input) ?? false;
        await sink.flush();
        return stopped;
      },
      retainThread: async (input) => { await adapter!.retainThread?.(input); },
      prepareRewind: (input) => adapter!.prepareRewind(input),
      discardRewind: (input) => adapter!.discardRewind(input),
      renameWork: (input) => adapter!.renameWork(input),
      archiveWork: (input) => adapter!.archiveWork(input),
      unarchiveWork: (input) => adapter!.unarchiveWork(input),
      clearGoal: (input) => adapter!.clearGoal(input),
      updateThreadSettings: async (input) => adapter!.updateThreadSettings
        ? adapter!.updateThreadSettings(input)
        : { status: 'unsupported' as const, reason: 'thread settings are not available on this host' },
      deliverInteractiveResolve: (input) => interactiveRequests.resolve(input),
      startTerminal: (input) => enrolledPty!.startTerminal(input),
      // Remote CLI Agents and multi-machine Teams are deferred. Leave the
      // optional CLI handler absent so even authenticated host RPC rejects it.
      writeTerminal: input => enrolledPty!.writeTerminal(input),
      resizeTerminal: input => enrolledPty!.resizeTerminal(input),
      stopTerminal: input => enrolledPty!.stopTerminal(input),
      listModels: (input) => adapter!.listModels(input),
      providerHealth: (input) => adapter!.providerHealth(input)
    });
  })();
  // Finish loading before readiness is acknowledged; corruption leaves ambient
  // gateway configuration available and makes only this settings surface unavailable.
  const savedEnvironmentReady = options.runtime ? Promise.resolve() : savedEnvironment!.initialize().catch(() => {
    console.warn('[environment] Saved environment could not be loaded; existing machine configuration is preserved.');
  });
  runtime.emit = (event: HostEventEnvelope) => {
    if (event.kind === 'terminal.exited' && event.terminalId) runtime.terminals.delete(event.terminalId);
    sink.emit(event);
  };

  const projectCatalogue = runtime.projectCatalogue ??= new ProjectCatalogue(runtime.dataDir, options.localProjectDataDir ?? options.localPeerAppDataDir ?? runtime.dataDir,
    revision => runtime.emit({ kind: 'project.catalogue.changed', payload: { revision } }));

  const brokerTask = !options.runtime && options.dataDir
    ? startDesktopBrowserBroker({
      dataDir: options.dataDir,
      hostId: options.hostId,
      serverUrl: options.serverUrl,
      onChanged: (event) => {
        sink.emit({ kind: 'desktop.browser.changed', payload: event });
      }
    }).then((broker) => {
      if (closed) {
        return broker.close().then(() => null);
      }
      desktopBrowserBroker = broker;
      runtime.desktopBrowserBroker = broker;
      if (socket?.connected) broker.setConnected(true);
      return broker;
    }).catch(() => null)
    : Promise.resolve(null);

  const previewTunnel = new HostPreviewTunnel(options.serverUrl, options.connectCredential);
  runtime.previewTunnel = previewTunnel;
  socket = createHostServerSocket({
    serverUrl: options.serverUrl,
    hostId: options.hostId,
    hostKey: options.hostKey,
    connectCredential: options.connectCredential,
    instanceId,
    keepRetryingStartup: options.keepRetryingStartup,
    getRuntimeSnapshot: () => enrollmentCapability === 'peer.forward' ? { threads: [], loadedEnvironments: [] }
      : adapter?.getRuntimeSnapshot?.() ?? { threads: [], loadedEnvironments: [] },
    onTerminated: () => { void stopConnection().catch(() => undefined); },
    onHello: async hello => {
      await savedEnvironmentReady;
      if (options.expectedRemoteInstanceId !== undefined && hello.productInstanceId !== options.expectedRemoteInstanceId) {
        void stopConnection().catch(() => undefined);
        return;
      }
      enrollmentCapability = options.enrollmentCapability === 'peer.forward' || hello.enrollmentCapability === 'peer.forward'
        ? 'peer.forward' : 'execution';
      await peerControl.hello(hello.productInstanceId, enrollmentCapability);
      if (enrollmentCapability === 'execution') {
        await (runtime.pluginHosts ?? pluginHosts).reconcileGenerations(hello.pluginHostGenerations);
      }
    },
    onConnectionChange: connected => {
      connectionGeneration++;
      if (!connected) {
        delivery.cancel();
        machineEnvironment?.clear();
        runtime.peerForwarder?.cancelAll();
        peerControl.cancelAll();
      }
      desktopBrowserBroker?.setConnected(connected);
      previewTunnel.setConnected(connected);
      options.onConnectionChange?.(connected);
      if (connected) {
        if (enrollmentCapability === 'execution') {
          projectCatalogue.start();
          void projectCatalogue.refresh().then(() => runtime.emit({ kind: 'project.catalogue.changed', payload: {} })).catch(() => {});
        }
        void sink.flush();
      }
    },
    onSocketClose: options.onSocketClose,
    onMessage: (parsed, reply) => {
      if (delivery.accept(parsed)) return;
      if (!parsed || typeof parsed !== 'object' || (parsed as { type?: string }).type !== 'host-rpc.request') return;
      if ((parsed as { command?: { type?: string } }).command?.type === 'peer.control') {
        const request = HostRpcRequestMessageSchema.safeParse(parsed);
        if (!request.success || request.data.command.type !== 'peer.control') {
          const requestId = (parsed as { requestId?: unknown }).requestId;
          reply(JSON.stringify({ type: 'host-rpc.response', protocolVersion: HOST_RPC_PROTOCOL_VERSION,
            requestId: typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 128 ? requestId : 'unknown',
            ok: false, error: { code: 'invalid_request', message: 'unknown or invalid host-rpc request' } }));
          return;
        }
        void peerControl.forward(request.data.command).then(result => reply(JSON.stringify({
          type: 'host-rpc.response', protocolVersion: HOST_RPC_PROTOCOL_VERSION, requestId: request.data.requestId,
          commandType: 'peer.control', ok: true, result
        })), () => reply(JSON.stringify({ type: 'host-rpc.response', protocolVersion: HOST_RPC_PROTOCOL_VERSION,
          requestId: request.data.requestId, commandType: 'peer.control', ok: false,
          error: { code: 'peer_control_failed', message: 'peer control unavailable or not authorized' } })));
        return;
      }
      if (enrollmentCapability !== 'execution' &&
        (parsed as { command?: { type?: string } }).command?.type !== 'peer.forward') {
        reply(JSON.stringify({ type: 'host-rpc.response', protocolVersion: HOST_RPC_PROTOCOL_VERSION,
          requestId: (parsed as { requestId?: string }).requestId ?? 'unknown', ok: false,
          error: { code: 'capability_denied', message: 'host enrollment does not authorize command' } }));
        return;
      }
      void handleHostRpcRequest(runtime, parsed).then(response => reply(JSON.stringify(response)));
    }
  });

  function stopConnection(): Promise<void> {
    return stopTask ??= disposeConnection();
  }

  async function disposeConnection(): Promise<void> {
    closed = true;
    runtime.executionLeases?.close();
    runtime.peerForwarder?.close();
    peerControl.close();
    delivery.cancel();
    machineEnvironment?.clear();
    options.onConnectionChange?.(false);
    socket?.close();
    await savedEnvironmentReady;
    await savedEnvironment?.clear();
    previewTunnel.close();
    runtime.peerSsh?.close?.();
    await peerControl.whenIdle();
    await pluginHosts.shutdown();
    await adapter?.dispose();
    enrolledPty?.dispose();
    await projectCatalogue.close();
    await sink.dispose();
    const broker = desktopBrowserBroker ?? await brokerTask;
    desktopBrowserBroker = null;
    runtime.desktopBrowserBroker = undefined;
    await broker?.close();
  }

  return {
    runtime,
    sink,
    ready: socket.ready,
    close: () => stopConnection()
  };
}
