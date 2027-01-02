import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { LOCAL_SCRIPT_TASK_TYPE, type ThreadEvent } from '@zana-ai/zcc-domain/thread-runtime';
import {
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  initializeResultSchema,
  threadIdentityNotificationSchema,
  threadOpenWorkNotificationSchema,
  sessionReplacedNotificationSchema,
  threadDeltaNotificationParamsSchema,
  toolCallRequestParamsSchema,
  toolCallResultSchema,
} from '@zana-ai/zcc-provider-bridge-protocol';
import { createDeltaAssembler } from '@zana-ai/zcc-provider-bridge-protocol/assembler';
import { readBoundedLines } from '@zana-ai/zcc-provider-bridge-protocol/bridge-kit';

export interface ServerBridgeToolCall {
  threadId: string;
  providerThreadId: string;
  turnId: string | null;
  callId: string;
  tool: string;
  arguments: Record<string, unknown>;
}
export interface ServerBridgeClientOptions {
  artifactPath: string;
  artifactDigest: string;
  dataDir: string;
  pluginId: string;
  providerId?: string;
  env?: Readonly<Record<string, string | undefined>>;
  onProgramCapacity?(threadId: string, jobId: string, deadline: number): boolean;
  onSearchPermit?(threadId: string, provider: 'openai' | 'anthropic' | 'anthropic-fallback'): boolean;
  onQuota?(row: {
    provider?: string;
    threadId: string;
    providerThreadId: string;
    turnId: string;
    model: string;
    retryAt: number | null;
  }): Promise<{ key: string; label: string } | undefined>;
  onToolCall(params: ServerBridgeToolCall, signal: AbortSignal): Promise<unknown>;
  onEvent(event: ThreadEvent): void | boolean;
  onNotification?(method: string, params: unknown): void;
  onExit?(message: string): void;
  timeoutMs?: number;
}
export interface ServerBridgeClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

const MAX_ARTIFACT = 64 * 1024 * 1024;
const MAX_LINE = 8 * 1024 * 1024;
const MAX_PENDING = 64;
const TOOL_TIMEOUT_MS = 5 * 60_000;
const MAX_STDERR = 1024 * 1024;
const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string(), code: z.number() }).optional(),
});
const input = z.record(z.string(), z.unknown());

// The bootstrap is constant. Only the verified module and server-selected paths travel as arguments.
const bootstrap = `
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
const [file, pluginId, dataDir, tempDir] = process.argv.slice(1);
const {experimental_providerBridge: bridge} = await import(pathToFileURL(file).href);
if (bridge?.experimental_apiVersion !== 1 || typeof bridge.handleLine !== 'function') process.exit(1);
await bridge.start?.({pluginId,dataDir,tempDir});
const lines = createInterface({input:process.stdin, terminal:false});
lines.on('line', line => bridge.handleLine(line));
lines.once('close', () => bridge.onClose?.());
if(bridge.onSigterm) process.once('SIGTERM', () => bridge.onSigterm());
if(bridge.onSigint) process.once('SIGINT', () => bridge.onSigint());
`;

async function stage(options: ServerBridgeClientOptions) {
  if (
    !isAbsolute(options.artifactPath) ||
    !isAbsolute(options.dataDir) ||
    !/^[a-f0-9]{64}$/.test(options.artifactDigest)
  ) {
    throw new Error('Invalid server provider artifact');
  }
  const stat = await lstat(options.artifactPath);
  if (!stat.isFile() || !stat.size || stat.size > MAX_ARTIFACT)
    throw new Error('Invalid server provider artifact size');
  const file = await open(options.artifactPath, 'r');
  const bytes = Buffer.alloc(stat.size);
  try {
    let cursor = 0;
    while (cursor < bytes.length) {
      const { bytesRead } = await file.read(bytes, cursor, bytes.length - cursor, cursor);
      if (!bytesRead) throw new Error('Incomplete server provider artifact');
      cursor += bytesRead;
    }
  } finally {
    await file.close();
  }
  if (createHash('sha256').update(bytes).digest('hex') !== options.artifactDigest)
    throw new Error('Server provider artifact integrity check failed');
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
  if (!(await lstat(options.dataDir)).isDirectory()) throw new Error('Unsafe server provider directory');
  const dataDir = await realpath(options.dataDir);
  const directory = await mkdtemp(join(dataDir, '.provider-'));
  try {
    const path = join(directory, 'host.mjs');
    await writeFile(path + '.tmp', bytes, { flag: 'wx', mode: 0o600 });
    await rename(path + '.tmp', path);
    return { path, directory, dataDir };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function createServerBridgeClient(
  options: ServerBridgeClientOptions,
): Promise<ServerBridgeClient> {
  const { path, directory, dataDir } = await stage(options);
  const env: NodeJS.ProcessEnv = {
    ELECTRON_RUN_AS_NODE: '1',
    NODE_NO_WARNINGS: '1',
    TMPDIR: directory,
    TEMP: directory,
    TMP: directory,
    HOME: directory,
    USERPROFILE: directory,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  const secrets: string[] = [];
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (!value || !/^[A-Z][A-Z0-9_]{0,63}_(API_KEY|MODEL)$/.test(key) || key.startsWith('ZCC_')) continue;
    env[key] = value;
    if (key.endsWith('_API_KEY')) secrets.push(value);
  }
  function redact(message: string) {
    for (const secret of secrets) message = message.replaceAll(secret, '[redacted]');
    return message.slice(0, 800);
  }
  const launched = (() => {
    try {
      return spawn(
        process.execPath,
        ['--input-type=module', '--eval', bootstrap, '--', path, options.pluginId, dataDir, directory],
        {
          env,
          cwd: directory,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
    } catch {
      return null;
    }
  })();
  if (!launched) {
    await rm(directory, { recursive: true, force: true });
    throw new Error('Cannot launch server provider');
  }

  const child = launched;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >();
  const active = new Map<
    string | number,
    { abort: AbortController; threadId: string; turnId: string | null }
  >();
  const identities = new Map<string, string>();
  const bound = new Set<string>();
  const assemblers = new Map<string, ReturnType<typeof createDeltaAssembler>>();
  let serial = 0;
  let closed = false;
  let stopping: Promise<void> | undefined;
  let stderrBytes = 0;
  const exited = new Promise<void>((res) => child.once('close', () => res()));
  function send(message: unknown) {
    const wire = JSON.stringify(message) + '\n';
    if (
      closed ||
      !child.stdin.writable ||
      Buffer.byteLength(wire) > MAX_LINE ||
      child.stdin.writableLength > MAX_LINE
    )
      throw new Error('Server provider transport unavailable');
    child.stdin.write(wire);
  }
  function close(reason?: string) {
    if (stopping) return stopping;
    closed = true;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(reason ?? 'Server provider closed'));
    }
    pending.clear();
    for (const { abort } of active.values()) abort.abort();
    active.clear();
    identities.clear();
    bound.clear();
    assemblers.clear();
    stopping = (async () => {
      child.stdin.end();
      const terminate = setTimeout(() => child.kill('SIGTERM'), 1000);
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      try {
        await exited;
      } finally {
        clearTimeout(terminate);
        clearTimeout(force);
        await rm(directory, { recursive: true, force: true });
      }
    })();
    if (reason) options.onExit?.(reason);
    return stopping;
  }
  const fail = (message: string) => {
    void close(message).catch(() => {});
  };
  function rejectCall(id: number | string) {
    if (!closed) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Tool request unavailable' } });
  }
  async function tool(id: number | string, raw: unknown) {
    const parsed = toolCallRequestParamsSchema.safeParse(raw);
    if (!parsed.success || active.size >= MAX_PENDING || active.has(id)) {
      rejectCall(id);
      return;
    }
    const p = parsed.data;
    const args = input.safeParse(p.arguments ?? {});
    const threadId = p.threadId;
    if (!threadId || identities.get(threadId) !== p.providerThreadId || !args.success) {
      rejectCall(id);
      return;
    }
    const assembler = assemblers.get(threadId);
    const turnId = p.turnId === null ? null : (assembler?.getBbTurnId(threadId, p.turnId) ?? p.turnId);
    const callId = assembler?.getBbItemId(threadId, p.callId) ?? p.callId;
    const abort = new AbortController();
    active.set(id, { abort, threadId, turnId });
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error('Tool request cancelled'));
      abort.signal.addEventListener('abort', cancel, { once: true });
    });
    const deadline = setTimeout(() => {
      abort.abort();
      try {
        rejectCall(id);
      } catch {
        fail('Unable to cancel tool request');
      }
    }, TOOL_TIMEOUT_MS);
    try {
      const response = await Promise.race([
        cancelled,
        options.onToolCall(
          {
            threadId,
            providerThreadId: p.providerThreadId,
            turnId,
            callId,
            tool: p.tool,
            arguments: args.data,
          },
          abort.signal,
        ),
      ]);
      if (abort.signal.aborted) return;
      const result = toolCallResultSchema.parse(response);
      send({ jsonrpc: '2.0', id, result: { success: result.success, contentItems: result.contentItems } });
    } catch {
      if (!abort.signal.aborted) rejectCall(id);
    } finally {
      clearTimeout(deadline);
      abort.signal.removeEventListener('abort', cancel);
      active.delete(id);
    }
  }

  function receive(line: string) {
    if (closed) return;
    try {
      const m = envelope.parse(JSON.parse(line));
      if (m.method !== undefined) {
        if (m.id !== undefined) {
          if (m.method === 'program/capacity') {
            const p = z
              .strictObject({
                threadId: z.string(),
                providerThreadId: z.string(),
                jobId: z.uuid(),
                deadline: z.int().nonnegative(),
              })
              .parse(m.params);
            const granted =
              identities.get(p.threadId) === p.providerThreadId &&
              options.onProgramCapacity?.(p.threadId, p.jobId, p.deadline) === true;
            send({ jsonrpc: '2.0', id: m.id, result: granted });
          } else if (m.method === 'search/permit') {
            const p = z
              .strictObject({
                threadId: z.string(),
                providerThreadId: z.string(),
                provider: z.enum(['openai', 'anthropic', 'anthropic-fallback']),
              })
              .parse(m.params);
            const granted =
              identities.get(p.threadId) === p.providerThreadId &&
              options.onSearchPermit?.(p.threadId, p.provider) === true;
            send({ jsonrpc: '2.0', id: m.id, result: granted });
          } else if (m.method === 'account/quota' && options.onQuota) {
            const id = m.id;
            const row = z
              .strictObject({
                threadId: z.string(),
                providerThreadId: z.string(),
                turnId: z.string(),
                provider: z
                  .string()
                  .regex(/^[a-z]{1,32}$/)
                  .optional(),
                model: z.string().regex(/^[\w.-]{1,128}$/),
                retryAt: z.number().int().nullable(),
              })
              .parse(m.params);
            if (identities.get(row.threadId) !== row.providerThreadId) {
              rejectCall(id);
              return;
            }
            row.turnId = assemblers.get(row.threadId)?.getBbTurnId(row.threadId, row.turnId) ?? row.turnId;
            void options
              .onQuota(row)
              .then((value) => {
                if (closed) return;
                if (!value) {
                  rejectCall(id);
                  return;
                }
                if (!secrets.includes(value.key)) secrets.push(value.key);
                send({ jsonrpc: '2.0', id, result: value });
              })
              .catch(() => rejectCall(id));
          } else if (m.method !== 'item/tool/call') rejectCall(m.id);
          else void tool(m.id, m.params).catch(() => fail('Invalid server provider tool response'));
          return;
        }
        if (m.method === 'thread/delta') {
          const { threadId, deltas } = threadDeltaNotificationParamsSchema.parse(m.params);
          const providerThreadId = identities.get(threadId);
          if (!providerThreadId) throw new Error();
          let assembler = assemblers.get(threadId);
          if (!assembler) {
            assembler = createDeltaAssembler({ providerId: options.providerId ?? options.pluginId });
            assemblers.set(threadId, assembler);
          }
          for (const event of assembler.assemble({ threadId, deltas })) {
            if (event.type === 'turn/completed' && event.scope.kind === 'turn') {
              for (const call of active.values()) {
                if (call.threadId === threadId && call.turnId === event.scope.turnId) call.abort.abort();
              }
            }
            const script =
              (event.type === 'item/started' ||
                event.type === 'item/backgroundTask/progress' ||
                event.type === 'item/backgroundTask/completed') &&
              event.item.type === 'backgroundTask' &&
              event.item.taskType === LOCAL_SCRIPT_TASK_TYPE
                ? event.item
                : undefined;
            if (script) script.id = `job:${z.uuid().parse(script.familyId)}`;
            const persisted = options.onEvent({
              ...event,
              threadId,
              ...('providerThreadId' in event ? { providerThreadId } : {}),
            });
            if (script && event.type === 'item/backgroundTask/completed' && persisted !== false) {
              for (const call of active.values()) {
                if (call.threadId === threadId && call.turnId === script.id) call.abort.abort();
              }
              void request('thread/backgroundTask/ack', {
                threadId,
                providerThreadId,
                providerItemId: script.id,
              }).catch(() => {
                if (!closed) fail('Provider did not acknowledge script completion');
              });
            }
          }
          return;
        }
        if (m.method === 'thread/catalogMetrics') {
          const metrics = z
            .object({
              threadId: z.string(),
              mode: z.enum(['direct', 'both', 'code-only']),
              count: z.int().nonnegative(),
              bytes: z.int().nonnegative(),
            })
            .parse(m.params);
          if (!bound.has(metrics.threadId)) throw new Error();
          if (process.env.ZANA_HARNESS_CATALOG_METRICS === '1') {
            console.info('[provider catalog]', {
              mode: metrics.mode,
              count: metrics.count,
              bytes: metrics.bytes,
            });
          }
        } else if (m.method === 'thread/identity') {
          const identity = threadIdentityNotificationSchema.parse(m.params);
          if (!bound.has(identity.threadId)) throw new Error();
          identities.set(identity.threadId, identity.providerThreadId);
          options.onNotification?.(m.method, identity);
        } else if (m.method === 'session/replaced' || m.method === 'thread/openWork') {
          const notification = (
            m.method === 'session/replaced'
              ? sessionReplacedNotificationSchema
              : threadOpenWorkNotificationSchema
          ).parse(m.params);
          if (!bound.has(notification.threadId)) throw new Error();
          options.onNotification?.(m.method, notification);
        }
        return;
      }
      if (typeof m.id !== 'number') return;
      const waiting = pending.get(m.id);
      if (!waiting) return;
      pending.delete(m.id);
      clearTimeout(waiting.timer);
      if (m.error)
        waiting.reject(Object.assign(new Error(redact(m.error.message)), { code: m.error.code }));
      else if ('result' in m) waiting.resolve(m.result);
      else waiting.reject(new Error('Empty server provider response'));
    } catch {
      fail('Invalid server provider message');
    }
  }
  child.on('error', () => fail('Server provider process failed'));
  child.once('close', () => {
    if (!closed) fail('Server provider exited');
  });
  child.stdin.on('error', () => fail('Server provider input failed'));
  child.stdout.on('error', () => fail('Server provider output failed'));
  child.stderr.on('error', () => fail('Server provider diagnostics failed'));
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.length;
    if (stderrBytes > MAX_STDERR) fail('Server provider diagnostics limit exceeded');
  });
  readBoundedLines({
    input: child.stdout,
    maxLineBytes: MAX_LINE,
    onLine: receive,
    onOverflow: () => fail('Server provider message too large'),
  });

  async function request(method: string, params: Record<string, unknown>) {
    if (closed || pending.size >= MAX_PENDING) throw new Error('Server provider unavailable');
    const id = ++serial;
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
    const binding = threadId && (method === 'thread/start' || method === 'thread/resume');
    const release =
      method === 'thread/discard' || (method === 'thread/stop' && params.intent === 'release');
    const isNew = binding && !bound.has(threadId);
    if (binding) bound.add(threadId);
    if (threadId && (method === 'thread/stop' || method === 'turn/steer')) {
      const key = method === 'thread/stop' ? 'activeTurnId' : 'expectedTurnId';
      const turn = params[key];
      if (method === 'thread/stop')
        for (const call of active.values()) {
          if (call.threadId === threadId && (release || (typeof turn === 'string' && call.turnId === turn)))
            call.abort.abort();
        }
      if (typeof turn === 'string')
        params = { ...params, [key]: assemblers.get(threadId)?.getProviderTurnId(threadId, turn) ?? turn };
    }
    const unbind = () => {
      if (threadId) {
        for (const call of active.values()) if (call.threadId === threadId) call.abort.abort();
        identities.delete(threadId);
        bound.delete(threadId);
        assemblers.delete(threadId);
      }
    };
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(
          () => fail('Server provider request timed out'),
          options.timeoutMs ?? 30000,
        );
        pending.set(id, { resolve, reject, timer });
        try {
          send({ jsonrpc: '2.0', id, method, params });
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
      if (release) unbind();
      return result;
    } catch (error) {
      if (isNew) unbind();
      throw error;
    }
  }

  try {
    const handshake = initializeResultSchema.parse(
      await request('initialize', {
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        client: { name: 'Zana server', version: '1.0.0' },
        grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
      }),
    );
    const [min, max] = handshake.capabilities.grammarVersions;
    if (
      handshake.protocolVersion !== PROVIDER_BRIDGE_PROTOCOL_VERSION ||
      min > 3 ||
      max < 3 ||
      handshake.capabilities.approvalEnforcedBy !== 'runtime'
    )
      throw new Error('Incompatible server provider');
    return { request, close: () => close() };
  } catch (error) {
    await close();
    throw error;
  }
}
