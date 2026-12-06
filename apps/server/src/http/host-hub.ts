import { z } from 'zod';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  HOST_RPC_PROTOCOL_VERSION,
  HOST_HEARTBEAT_INTERVAL_MS,
  HOST_LEASE_TIMEOUT_MS,
  HostHeartbeatMessageSchema,
  HostHeartbeatAckMessageSchema,
  HostEventAckMessageSchema,
  HostEventBatchMessageSchema,
  HostHelloMessageSchema,
  HostHelloOkMessageSchema,
  HostReadyMessageSchema,
  HostReadyOkMessageSchema,
  type HostRuntimeSnapshot,
  HostRpcCommandSchema,
  HostRpcRequestMessageSchema,
  HostRpcResponseMessageSchema,
  parseHostRpcResult,
  type HostEventBatchMessage,
  type HostRpcCommand,
  type HostRpcCommandType,
  type HostRpcResponseMessage
} from '@zana-ai/zcc-contracts/host-rpc';
import {
  appendConversationThreadEvent,
  appendThreadEvent,
  closeHostSession,
  getConversationTurnStart,
  disconnectLiveThreadsForHost,
  getConversationThread,
  getHost,
  getLatestSessionForHost,
  getThread,
  markHostProtocolRejected,
  markHostSeen,
  openHostSession,
  applyConversationThreadLifecycleEvent,
  updateThreadStatus,
  type ApplyConversationThreadLifecycleEventOutcome,
  type ZccDatabase
} from '@zana-ai/zcc-db';
import {
  providerThreadIdFromPayload,
  rememberConversationProviderThreadId
} from '../services/threads/conversation-provider-identity.js';
import {
  interruptLiveConversationThreadsForHost,
  reconcileHostRuntimeSnapshot,
  shouldInterruptLiveThreadsOnNewHostInstance
} from '../services/threads/conversation-host-recovery.js';
import {
  conversationLifecycleEventForHostEvent,
  isRootConversationCompactionCompleted,
  isNestedConversationTurnCompletion
} from '../services/threads/conversation-host-event-status.js';
import { shouldSyncPlanForConversationEvent, syncPlanFromLatestEvents } from '../services/threads/conversation-plan.js';
import type { ProductHub } from './product-hub.js';
import { isBackgroundTaskLifecyclePayload } from '@zana-ai/zcc-thread-view';
import type { ThreadLifecycleEvent } from '@zana-ai/zcc-domain/thread-runtime';
import { appendBoundedTerminalOutput } from './terminal-output-buffer.js';
import { desktopBrowserChangedSchema } from '@zana-ai/zcc-host-daemon-contract';
import { DesktopBrowserError, syncDesktopBrowserTabs } from '../services/desktop-browsers.js';
import { commitHostEventBatch } from './host-event-commit.js';
import { readHostEventReceipt, writeHostEventReceipt } from './host-event-receipts.js';

export interface HostTerminalSessionRecord {
  hostId: string;
  daemonInstanceId?: string;
  status: 'starting' | 'running' | 'exited';
  exitCode?: number;
  finishedAt?: number;
  outputText?: string;
  outputTruncated?: boolean;
  outputEndOffset?: number;
}

export class HostUnavailableError extends Error {
  readonly code = 'host-unavailable';
  /** True when the command never reached a host (not connected / not authorized), as opposed to a timeout or mid-call disconnect. */
  readonly unreachable: boolean;
  constructor(message = 'host session is not connected', options: { unreachable?: boolean } = {}) {
    super(message);
    this.unreachable = options.unreachable === true;
    this.name = 'HostUnavailableError';
  }
}

export class AmbiguousHostError extends Error {
  readonly code = 'ambiguous-host';
  constructor(message = 'hostId is required when more than one host is connected') {
    super(message);
    this.name = 'AmbiguousHostError';
  }
}

export function hashHostKey(hostKey: string): string {
  return createHash('sha256').update(hostKey).digest('hex');
}

export function generateHostKey(): string {
  return randomBytes(32).toString('hex');
}

export function hostKeyMatches(hostKey: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashHostKey(hostKey), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

interface PendingRpc {
  commandType: HostRpcCommandType;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ConnectedHostSession {
  hostId: string;
  instanceId: string;
  socket: WebSocket;
  connectedAt: number;
  lastHeartbeatAt: number | null;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;
// Managed provisioning can run a setup script for its entire configured
// timeout, after fetching/checkout/include copy and before discovery/rollback.
const WORKTREE_PREPARATION_ALLOWANCE_MS = 2 * 60_000;
/** Turn-length host RPCs (`thread.start`, `turn.submit`) wait for `runTurn()`. */
export const LIVE_TURN_COMMAND_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export function createHostHub(
  db: ZccDatabase,
  hub: ProductHub,
  terminalSessions: Map<string, HostTerminalSessionRecord> = new Map(),
  options?: {
    onNewHostInstance?: (hostId: string) => void;
    onHostConnected?: (hostId: string) => void;
    onProjectCatalogueChanged?: (hostId: string) => void;
    pluginHostGenerations?: () => Array<{ pluginId: string; generation: string }>;
    productInstanceId?: string;
    onConversationEvent?: (input: {
      threadId: string;
      type: string;
      payload: unknown;
    }) => void;
    onConversationLifecycle?: (input: {
      threadId: string;
      event: ThreadLifecycleEvent;
      outcome: ApplyConversationThreadLifecycleEventOutcome;
    }) => void;
    onPluginHostEvent?: (event: import('../plugins/plugin-api.js').PluginHostEvent) => void;
    onHostDisconnected?: (hostId: string) => void;
  }
) {
  const sessions = new Map<string, ConnectedHostSession>();
  const handshakes = new Map<WebSocket, () => void>();
  // One lease sweep per hub, disposed with the server. A half-open socket
  // cannot keep an unreachable machine marked online indefinitely.
  const leaseTimer = setInterval(() => {
    const now = Date.now();
    for (const [hostId, session] of sessions) {
      if (now - (session.lastHeartbeatAt ?? session.connectedAt) > HOST_LEASE_TIMEOUT_MS) {
        detach(hostId, 'heartbeat-timeout');
        session.socket.terminate();
      }
    }
  }, HOST_HEARTBEAT_INTERVAL_MS);
  leaseTimer.unref();
  const pending = new Map<string, PendingRpc>();
  const connectWaiters = new Map<string, Array<{
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>>();

  function connectedHostIds(): string[] {
    return [...sessions.keys()];
  }

  function getSession(hostId: string): ConnectedHostSession | undefined {
    return sessions.get(hostId);
  }

  function ensureHostSessionReady(hostId: string): ConnectedHostSession {
    const session = sessions.get(hostId);
    if (!session || session.socket.readyState !== session.socket.OPEN) {
      throw new HostUnavailableError(`host ${hostId} is not connected`, { unreachable: true });
    }
    return session;
  }

  function resolveHostId(explicit?: string): string {
    if (explicit) {
      ensureHostSessionReady(explicit);
      return explicit;
    }
    const ids = connectedHostIds();
    if (ids.length === 0) throw new HostUnavailableError(undefined, { unreachable: true });
    if (ids.length > 1) throw new AmbiguousHostError();
    return ids[0]!;
  }

  function detach(hostId: string, reason: string): void {
    const session = sessions.get(hostId);
    if (!session) return;
    sessions.delete(hostId);
    closeHostSession(db, hostId, reason);
    hub.emit('hosts:changed', undefined);
    options?.onHostDisconnected?.(hostId);
    for (const [requestId, waiter] of pending) {
      if (requestId.startsWith(`${hostId}:`)) {
        clearTimeout(waiter.timer);
        pending.delete(requestId);
        waiter.reject(new HostUnavailableError(`host ${hostId} disconnected`));
      }
    }
  }

  function attach(socket: WebSocket, hostId: string, instanceId: string, runtime: HostRuntimeSnapshot): void {
    const previousLive = sessions.get(hostId);
    const previousPersisted = getLatestSessionForHost(db, hostId);
    if (previousLive && previousLive.socket !== socket) {
      // Pending RPCs belong to the old socket even when a daemon reconnects
      // with the same lifetime id. They cannot be settled by its replacement.
      detach(hostId, 'connection-replaced');
      previousLive.socket.close(previousLive.instanceId === instanceId ? 4004 : 4003, 'Host connection replaced');
    }
    if (shouldInterruptLiveThreadsOnNewHostInstance(
      previousPersisted?.instanceId ?? previousLive?.instanceId ?? null,
      instanceId
    )) {
      disconnectLiveThreadsForHost(db, hostId);
      interruptLiveConversationThreadsForHost(db, hub, { hostId, reason: 'host-daemon-restarted' });
      options?.onNewHostInstance?.(hostId);
    }
    for (const [id, terminal] of terminalSessions) {
      if (terminal.hostId !== hostId || terminal.status === 'exited') continue;
      if (terminal.daemonInstanceId === instanceId) continue;
      // No replayed launch: the old daemon no longer owns this process. Missing
      // lifetime identity (legacy records) also cannot authorize a replacement.
      terminal.status = 'exited';
      terminal.finishedAt = Date.now();
      terminal.exitCode = -1;
      terminalSessions.set(id, terminal);
      hub.emit('terminals:exit', { sessionId: id, code: -1 });
      hub.emit('terminals:updated', { sessionId: id });
    }
    if (previousPersisted?.instanceId === instanceId) reconcileHostRuntimeSnapshot(db, hub, hostId, runtime);
    openHostSession(db, { hostId, instanceId, hostName: getHost(db, hostId)?.name ?? 'host' });
    markHostSeen(db, hostId);
    sessions.set(hostId, { hostId, instanceId, socket, connectedAt: Date.now(), lastHeartbeatAt: null });
    socket.send(JSON.stringify(HostReadyOkMessageSchema.parse({
      type: 'host.ready-ok', protocolVersion: HOST_RPC_PROTOCOL_VERSION, hostId, instanceId
    })));
    hub.emit('hosts:changed', undefined);
    options?.onHostConnected?.(hostId);
    const waiters = connectWaiters.get(hostId);
    if (waiters) {
      connectWaiters.delete(hostId);
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    }
    socket.on('close', () => {
      const current = sessions.get(hostId);
      if (current?.socket === socket) detach(hostId, 'socket-closed');
    });
    socket.on('message', (raw) => {
      if (sessions.get(hostId)?.socket !== socket) return;
      void handleInbound(hostId, raw.toString());
    });
  }

  async function handleInbound(hostId: string, raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const session = sessions.get(hostId);
    if (!session) return;

    if (HostHeartbeatMessageSchema.safeParse(parsed).success) {
      session.lastHeartbeatAt = Date.now();
      if (session.socket.readyState === session.socket.OPEN) {
        session.socket.send(JSON.stringify(HostHeartbeatAckMessageSchema.parse({ type: 'heartbeat-ack' })));
      }
      return;
    }

    const response = HostRpcResponseMessageSchema.safeParse(parsed);
    if (response.success) {
      settleRpc(hostId, response.data);
      return;
    }
    const batch = HostEventBatchMessageSchema.safeParse(parsed);
    if (batch.success) {
      try { ingestEvents(session, batch.data); }
      catch { session.socket.close(1011, 'Host event batch could not be committed'); }
    }
  }

  function settleRpc(hostId: string, message: HostRpcResponseMessage): void {
    const waiter = pending.get(`${hostId}:${message.requestId}`);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(`${hostId}:${message.requestId}`);
    if (!message.ok) {
      waiter.reject(Object.assign(new Error(message.error.message), { code: message.error.code, delivery: 'rejected' }));
      return;
    }
    try {
      waiter.resolve(parseHostRpcResult(message.commandType, message.result));
    } catch (error) {
      waiter.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  function ingestEvents(
    session: ConnectedHostSession,
    batch: HostEventBatchMessage
  ): void {
    const host = getHost(db, session.hostId);
    if (!host || host.destroyedAt || host.enrollmentCapability !== 'execution') {
      session.socket.close(4003, 'host enrollment does not authorize execution events');
      detach(session.hostId, 'capability-denied');
      return;
    }
    if (batch.hostId !== session.hostId || batch.instanceId !== session.instanceId) {
      const ack = HostEventAckMessageSchema.parse({
        type: 'host.event-ack',
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        ...(batch.batchId ? { batchId: batch.batchId } : {}),
        accepted: 0,
        rejected: batch.events.map((_, index) => ({ index, reason: 'stale_instance' }))
      });
      if (session.socket.readyState === session.socket.OPEN) {
        session.socket.send(JSON.stringify(ack));
      }
      return;
    }

    const previousAck = readHostEventReceipt(db, batch);
    if (previousAck) {
      if (session.socket.readyState === session.socket.OPEN) session.socket.send(JSON.stringify(previousAck));
      return;
    }

    const rejected: Array<{ index: number; reason: string }> = [];
    let accepted = 0;
    const afterCommit: Array<() => void> = [];
    const committedHub: ProductHub = { ...hub, emit: (type, payload) => { afterCommit.push(() => hub.emit(type, payload)); } };
    commitHostEventBatch(db, terminalSessions, () => {
      const planThreads = new Set<string>();
      const dirtyTerminals = new Set<string>();
      const outputChunks = new Map<string, string[]>();
      let lastOutput: { sessionId: string; data: string; startOffset: number; endOffset: number } | undefined;
      batch.events.forEach((event, index) => {
        if (event.kind !== 'terminal.output' || event.terminalId !== lastOutput?.sessionId) lastOutput = undefined;
        if (event.kind === 'plugin.host.signal' || event.kind === 'plugin.host.worker-exited') {
          const payload = event.payload as Record<string, unknown> | null;
          if (!payload || typeof payload !== 'object' || typeof payload.pluginId !== 'string' || typeof payload.generation !== 'string'
            || (event.kind === 'plugin.host.signal' && typeof payload.signal !== 'string')) {
            rejected.push({ index, reason: 'invalid_payload' }); return;
          }
          const notice = { kind: event.kind, hostId: session.hostId, pluginId: payload.pluginId, generation: payload.generation,
            ...(typeof payload.signal === 'string' ? { signal: payload.signal } : {}), payload: payload.payload };
          afterCommit.push(() => options?.onPluginHostEvent?.(notice));
          accepted++; return;
        }
        if (event.kind === 'project.catalogue.changed') {
          if (!z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict().safeParse(event.payload).success) {
            rejected.push({ index, reason: 'invalid_payload' }); return;
          }
          afterCommit.push(() => options?.onProjectCatalogueChanged?.(session.hostId));
          accepted++; return;
        }
        if (event.kind === 'project.clone.progress') {
          accepted += 1;
          committedHub.emit('projects:cloneProgress', event.payload);
          return;
        }
        if (event.kind === 'desktop.browser.changed') {
          const parsed = desktopBrowserChangedSchema.safeParse(event.payload);
          if (!parsed.success) {
            rejected.push({ index, reason: 'invalid_payload' });
            return;
          }
          try {
            syncDesktopBrowserTabs(
              { db, hub: committedHub, asyncHub: hub, hostHub: { callHostOnlineRpc } as HostHub },
              {
                hostId: session.hostId,
                instanceId: parsed.data.instanceId,
                generation: parsed.data.generation,
                threadId: parsed.data.threadId
              },
              parsed.data.tabs
            );
            accepted += 1;
          } catch (error) {
            rejected.push({
              index,
              reason: error instanceof DesktopBrowserError && error.code === 'unknown-thread'
                ? 'unknown_thread'
                : 'desktop_browser_sync_failed'
            });
          }
          return;
        }
        if (event.kind === 'terminal.output' || event.kind === 'terminal.exited') {
          if (!event.terminalId) {
            rejected.push({ index, reason: 'unknown_terminal' });
            return;
          }
          const terminal = terminalSessions.get(event.terminalId);
          if (!terminal || terminal.hostId !== session.hostId || (terminal.daemonInstanceId && terminal.daemonInstanceId !== session.instanceId)) {
            rejected.push({ index, reason: 'unknown_terminal' });
            return;
          }
          accepted += 1;
          if (event.kind === 'terminal.output') {
            const data = event.payload && typeof event.payload === 'object' && 'data' in event.payload
              ? String((event.payload as { data: unknown }).data)
              : '';
            const record = terminalSessions.get(event.terminalId);
            if (record) {
              const startOffset = record.outputEndOffset ?? record.outputText?.length ?? 0;
              const chunks = outputChunks.get(event.terminalId) ?? [];
              chunks.push(data);
              outputChunks.set(event.terminalId, chunks);
              record.outputEndOffset = startOffset + data.length;
              dirtyTerminals.add(event.terminalId);
              if (lastOutput) {
                lastOutput.data += data;
                lastOutput.endOffset = record.outputEndOffset;
              } else {
                lastOutput = { sessionId: event.terminalId, data, startOffset, endOffset: record.outputEndOffset };
                committedHub.emit('terminals:data', lastOutput);
              }
            }
          } else {
            const exitCode = event.payload && typeof event.payload === 'object' && 'exitCode' in event.payload
              ? Number((event.payload as { exitCode: unknown }).exitCode)
              : 0;
            const record = terminalSessions.get(event.terminalId);
            if (record) {
              record.status = 'exited';
              record.exitCode = Number.isFinite(exitCode) ? exitCode : 0;
              record.finishedAt = Date.now();
              dirtyTerminals.add(event.terminalId);
            }
            committedHub.emit('terminals:exit', {
              sessionId: event.terminalId,
              code: Number.isFinite(exitCode) ? exitCode : 0,
              ...(event.payload && typeof event.payload === 'object' && 'reason' in event.payload && typeof event.payload.reason === 'string'
                ? { reason: event.payload.reason.slice(0, 240) } : {})
            });
            committedHub.emit('terminals:updated', { sessionId: event.terminalId });
          }
          return;
        }
        if (!event.threadId) {
          rejected.push({ index, reason: 'unknown_thread' });
          return;
        }
        const conversation = getConversationThread(db, event.threadId);
        if (conversation && conversation.hostId === session.hostId) {
          const eventType = event.kind === 'thread.event'
            && event.payload
            && typeof event.payload === 'object'
            && 'type' in event.payload
            ? String((event.payload as { type: unknown }).type)
            : event.kind;
          // Workspace-wide snapshots are redundant with completed file-change
          // items. Acknowledge delivery without allocating a history sequence.
          if (eventType === 'turn/diff/updated') {
            accepted += 1;
            return;
          }
          const stored = appendConversationThreadEvent(db, {
            threadId: event.threadId,
            type: eventType,
            payload: event.payload
          });
          accepted += 1;
          const providerThreadId = providerThreadIdFromPayload(event.payload);
          if (providerThreadId) {
            rememberConversationProviderThreadId(db, event.threadId, providerThreadId);
          }
          const lifecycleEvent = conversationLifecycleEventForHostEvent({
            kind: event.kind,
            payload: event.payload,
            threadStatus: conversation.status,
            nestedTurn: (event.kind === 'turn.completed' || eventType === 'turn/completed') && isNestedConversationTurnCompletion(
              event.payload,
              (turnId) => getConversationTurnStart(db, conversation.id, turnId)
            )
          });
          if (lifecycleEvent) {
            const outcome = applyConversationThreadLifecycleEvent(db, { threadId: event.threadId, event: lifecycleEvent });
            const threadId = event.threadId;
            afterCommit.push(() => options?.onConversationLifecycle?.({ threadId, event: lifecycleEvent, outcome }));
          }
          committedHub.emit('threads:event', {
            threadId: event.threadId,
            sequence: stored.sequence,
            kind: event.kind,
            type: eventType,
            payload: stored.payload
          });
          if (shouldSyncPlanForConversationEvent(eventType)) planThreads.add(event.threadId);
          if (isBackgroundTaskLifecyclePayload(eventType, event.payload)
            || isRootConversationCompactionCompleted(eventType, event.payload,
              turnId => getConversationTurnStart(db, conversation.id, turnId))) {
            const threadId = event.threadId;
            afterCommit.push(() => options?.onConversationEvent?.({
              threadId,
              type: eventType,
              payload: event.payload
            }));
          }
          return;
        }
        const thread = getThread(db, event.threadId);
        if (!thread || thread.hostId !== session.hostId) {
          rejected.push({ index, reason: 'unknown_thread' });
          return;
        }
        const stored = appendThreadEvent(db, {
          threadId: event.threadId,
          kind: event.kind,
          payload: event.payload
        });
        accepted += 1;
        if (event.kind === 'thread.started') updateThreadStatus(db, event.threadId, 'running');
        if (event.kind === 'turn.failed') updateThreadStatus(db, event.threadId, 'failed');
        committedHub.emit('threads:event', {
          threadId: event.threadId,
          sequence: stored.sequence,
          kind: event.kind,
          payload: event.payload
        });
      });
      // Persist the final bounded tail once per session in the same transaction
      // as its receipt. Cache mutations roll back and notifications wait for commit.
      for (const id of dirtyTerminals) {
        const record = terminalSessions.get(id)!;
        const chunks = outputChunks.get(id);
        if (chunks) {
          const next = appendBoundedTerminalOutput(
            { text: record.outputText ?? '', truncated: record.outputTruncated ?? false }, chunks.join('')
          );
          record.outputText = next.text;
          record.outputTruncated = next.truncated;
        }
        terminalSessions.set(id, record);
      }
      // Reconcile the committed batch once per affected thread, including its
      // terminal boundary. Avoid reparsing the same history for every delta.
      for (const threadId of planThreads) {
        try { syncPlanFromLatestEvents(db, threadId); }
        catch { /* plan import is advisory */ }
      }
      writeHostEventReceipt(db, batch, {
        type: 'host.event-ack', protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        ...(batch.batchId ? { batchId: batch.batchId } : {}), accepted, rejected
      });
    });
    for (const publish of afterCommit) {
      try { publish(); } catch (error) { console.error('Host event notification failed after commit', error); }
    }
    const ack = HostEventAckMessageSchema.parse({
      type: 'host.event-ack',
      protocolVersion: HOST_RPC_PROTOCOL_VERSION,
      ...(batch.batchId ? { batchId: batch.batchId } : {}),
      accepted,
      rejected
    });
    if (session.socket.readyState === session.socket.OPEN) {
      session.socket.send(JSON.stringify(ack));
    }
    if (accepted > 0) {
      const statusChanged = batch.events.some((event, index) => (
        event.kind !== 'plugin.host.signal'
        && event.kind !== 'plugin.host.worker-exited'
        && event.kind !== 'terminal.output'
        && event.kind !== 'terminal.exited'
        && event.kind !== 'project.clone.progress'
        && event.kind !== 'project.catalogue.changed'
        && event.kind !== 'desktop.browser.changed'
        && !rejected.some((row) => row.index === index)
      ));
      if (statusChanged) hub.emit('threads:updated', { hostId: session.hostId });
    }
  }

  function waitUntilConnected(hostId: string, timeoutMs = 90_000): Promise<void> {
    const session = sessions.get(hostId);
    if (session && session.socket.readyState === session.socket.OPEN) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const remaining = (connectWaiters.get(hostId) ?? []).filter((row) => row.timer !== timer);
        if (remaining.length > 0) connectWaiters.set(hostId, remaining);
        else connectWaiters.delete(hostId);
        reject(new HostUnavailableError(`host ${hostId} did not connect`));
      }, timeoutMs);
      const list = connectWaiters.get(hostId) ?? [];
      list.push({ resolve, reject, timer });
      connectWaiters.set(hostId, list);
    });
  }

  async function callHostOnlineRpc<T = unknown>(input: {
    hostId: string;
    command: HostRpcCommand;
    timeoutMs?: number;
  }): Promise<T> {
    const host = getHost(db, input.hostId);
    if (!host || host.destroyedAt || (host.enrollmentCapability !== 'execution' && input.command.type !== 'peer.forward' && input.command.type !== 'peer.control')) {
      throw new HostUnavailableError('host enrollment does not authorize command', { unreachable: true });
    }
    const session = ensureHostSessionReady(input.hostId);
    const command = HostRpcCommandSchema.parse(input.command);
    const requestId = randomUUID();
    const message = HostRpcRequestMessageSchema.parse({
      type: 'host-rpc.request',
      protocolVersion: HOST_RPC_PROTOCOL_VERSION,
      requestId,
      command
    });
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(`${input.hostId}:${requestId}`);
        reject(new HostUnavailableError(`host rpc timed out: ${command.type}`));
      }, input.timeoutMs ?? (command.type === 'environment.provision' && command.workspaceProvisionType === 'managed-worktree'
        ? command.setupTimeoutMs + WORKTREE_PREPARATION_ALLOWANCE_MS
        : DEFAULT_RPC_TIMEOUT_MS));
      pending.set(`${input.hostId}:${requestId}`, {
        commandType: command.type,
        resolve: (value) => resolve(value as T),
        reject,
        timer
      });
      try {
        session.socket.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(`${input.hostId}:${requestId}`);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function acceptHello(socket: WebSocket, hostId: string, raw: unknown): boolean {
    if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'host.hello') {
      const version = (raw as { protocolVersion?: unknown }).protocolVersion;
      if (typeof version === 'number' && version !== HOST_RPC_PROTOCOL_VERSION) {
        markHostProtocolRejected(db, hostId, version);
        return false;
      }
    }
    const hello = HostHelloMessageSchema.safeParse(raw);
    if (!hello.success) return false;
    if (hello.data.hostId !== hostId) return false;
    if (handshakes.size >= 128 || handshakes.has(socket)) return false;
    const cleanup = () => {
      clearTimeout(timer);
      handshakes.delete(socket);
      socket.off('message', onReady);
      socket.off('close', cleanup);
    };
    const onReady = (data: import('ws').RawData) => {
      let parsed: unknown;
      try { parsed = JSON.parse(data.toString()); } catch { /* rejected below */ }
      const ready = HostReadyMessageSchema.safeParse(parsed);
      cleanup();
      if (!ready.success || ready.data.hostId !== hostId || ready.data.instanceId !== hello.data.instanceId) {
        socket.close(4002, 'Invalid host readiness');
        return;
      }
      const host = getHost(db, hostId);
      if (!host || host.destroyedAt || (host.enrollmentCapability !== 'execution' &&
        (ready.data.runtime.threads.length > 0 || ready.data.runtime.loadedEnvironments.length > 0))) {
        socket.close(4003, 'host enrollment does not authorize runtime recovery');
        return;
      }
      attach(socket, hostId, hello.data.instanceId, ready.data.runtime);
    };
    const timer = setTimeout(() => { cleanup(); socket.close(1013, 'Host readiness timed out'); }, 10_000);
    timer.unref();
    handshakes.set(socket, cleanup);
    socket.on('message', onReady);
    socket.on('close', cleanup);
    if (socket.readyState === socket.OPEN) {
      const capability = getHost(db, hostId)?.enrollmentCapability;
      socket.send(JSON.stringify(HostHelloOkMessageSchema.parse({
        type: 'host.hello-ok',
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostId,
        ...(options?.productInstanceId ? { productInstanceId: options.productInstanceId,
          enrollmentCapability: capability ?? 'peer.forward' } : {}),
        pluginHostGenerations: capability === 'execution' ? options?.pluginHostGenerations?.() ?? [] : []
      })));
    }
    return true;
  }

  function close(): void {
    clearInterval(leaseTimer);
    for (const [socket, cleanup] of handshakes) { cleanup(); socket.close(); }
    for (const session of sessions.values()) {
      session.socket.close();
    }
    sessions.clear();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new HostUnavailableError('host hub closed'));
    }
    pending.clear();
    for (const waiters of connectWaiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new HostUnavailableError('host hub closed'));
      }
    }
    connectWaiters.clear();
  }

  return {
    connectedHostIds,
    getSession,
    ensureHostSessionReady,
    resolveHostId,
    callHostOnlineRpc,
    waitUntilConnected,
    acceptHello,
    requestRetryUpdate(hostId: string): void {
      const session = sessions.get(hostId);
      if (session && session.socket.readyState === session.socket.OPEN) {
        session.socket.close(4001, 'retry-update');
      }
    },
    detach,
    close
  };
}

export type HostHub = ReturnType<typeof createHostHub>;
