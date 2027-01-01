import { createHash } from 'node:crypto';
import { join, isAbsolute } from 'node:path';
import { mkdir, realpath } from 'node:fs/promises';
import {
  openEngine,
  type Engine,
  type EngineOptions,
  type EngineTool,
  type EngineEvent,
} from './engine.js';

export type RuntimeScope = Readonly<{
  pluginId: string;
  providerId: string;
  threadId: string;
  projectId: string;
}>;
export interface RuntimeHostV1 {
  version: 1;
  pluginId: string;
  providerId: string;
  dataDir: string;
  /** Supplied by the reviewed server host, never by a renderer or model. */
  authorized(scope: RuntimeScope, tool?: string): Promise<boolean>;
  deliver(
    scope: RuntimeScope,
    event: EngineEvent | { type: 'final'; requestId: string; text: string },
  ): void;
}
export interface RuntimeProfileV1 extends Pick<
  EngineOptions,
  'model' | 'models' | 'thinkingLevel' | 'instructions'
> {
  tools?: readonly EngineTool[];
  delivery?: 'final' | 'stream';
  quietResponse?: string;
  progress?: boolean;
}
const identifier = /^[a-zA-Z0-9_-]{1,160}$/;
const digest = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
/** For reviewed server-provider plugins. The product grant is still required. */
export function createProviderRuntime(host: RuntimeHostV1) {
  if (
    host.version !== 1 ||
    !identifier.test(host.providerId) ||
    !identifier.test(host.pluginId) ||
    !isAbsolute(host.dataDir)
  )
    throw Error('Unsupported runtime host or version');
  let disposed = false;
  const sessions = new Map<string, Promise<Engine>>();
  async function open(threadId: string, projectId: string, profile: RuntimeProfileV1) {
    if (!identifier.test(threadId) || !identifier.test(projectId) || disposed)
      throw Error('Invalid runtime scope');
    const scope = Object.freeze({
      pluginId: host.pluginId,
      providerId: host.providerId,
      projectId,
      threadId,
    });
    const key = digest([host.pluginId, host.providerId, projectId, threadId]);
    if (sessions.has(key) || sessions.size >= 16)
      throw Error('Runtime session already open or at capacity');
    let closed = false;
    const check = async (name?: string) => {
      if (closed || disposed || !(await host.authorized(scope, name)) || closed || disposed)
        throw Error('Runtime access unavailable');
    };
    const emit = (event: Parameters<RuntimeHostV1['deliver']>[1]) => {
      if (!closed && !disposed) host.deliver(scope, event);
    };
    const openSession = async () => {
      await check();
      const root = await realpath(host.dataDir);
      const dir = join(root, 'agent-v1-' + key);
      await mkdir(dir, { mode: 0o700, recursive: true });
      if ((await realpath(dir)) !== dir) throw Error('Invalid runtime storage');
      const tools: EngineTool[] = [];
      for (const tool of profile.tools ?? []) {
        if (!(await host.authorized(scope, tool.name))) continue;
        tools.push({
          ...tool,
          async execute(input, signal, id) {
            await check(tool.name);
            signal.throwIfAborted();
            return tool.execute(input, signal, id);
          },
        });
      }
      await check();
      const progress = new Set<string>();
      return openEngine({
        databasePath: join(dir, 'conversation.sqlite'),
        model: profile.model,
        models: profile.models,
        instructions: profile.instructions,
        thinkingLevel: profile.thinkingLevel,
        tools,
        onEvent(event) {
          if (event.type === 'text' && profile.delivery !== 'stream') return;
          if (event.type === 'tool-start' || event.type === 'tool-end') {
            const id = event.type + ':' + event.callId;
            if (!profile.progress || progress.has(id)) return;
            if (progress.size >= 512) progress.delete(progress.values().next().value!);
            progress.add(id);
          }
          emit(event);
        },
      });
    };
    const opening = openSession();
    sessions.set(key, opening);
    let engine: Engine;
    try {
      engine = await opening;
      await check();
    } catch (error) {
      sessions.delete(key);
      await opening.then(
        (e) => e.close(),
        () => {},
      );
      throw error;
    }
    const delivered = new Set<string>();
    async function finish(submission: Awaited<ReturnType<Engine['submit']>>) {
      const result = await submission.wait();
      await check();
      if (
        profile.delivery !== 'stream' &&
        result.text !== profile.quietResponse &&
        !delivered.has(submission.requestId)
      ) {
        if (delivered.size >= 128) delivered.delete(delivered.values().next().value!);
        delivered.add(submission.requestId);
        emit({ type: 'final', text: result.text, requestId: submission.requestId });
      }
      return result;
    }
    return {
      async send(requestId: string, text: string) {
        await check();
        return finish(await engine.submit({ text, requestId }));
      },
      async resume() {
        await check();
        const pending = await engine.attachPending();
        if (pending) return finish(pending);
      },
      async compact() {
        await check();
        return engine.compact();
      },
      abort: () => engine.abort(),
      async close() {
        if (closed) return;
        closed = true;
        try {
          await engine.close();
        } finally {
          sessions.delete(key);
        }
      },
    };
  }
  return {
    open,
    async dispose() {
      disposed = true;
      await Promise.allSettled([...sessions.values()].map(async (p) => (await p).close()));
      sessions.clear();
    },
  };
}
