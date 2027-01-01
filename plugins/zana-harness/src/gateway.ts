import { randomUUID } from 'node:crypto';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
import { z } from 'zod';

const gatewayId = 'zana-mcp-gateway';
const token = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9_:.\-]+$/);
const cursor = z.strictObject({ cursor: token.optional() });
const ref = z.strictObject({ handle: token, generation: token });
const call = ref.extend({ input: z.record(z.string(), z.unknown()) });
const descriptor = ref.extend({
  server: z.string().min(1).max(96),
  name: token,
  transport: z.enum(['http', 'stdio']),
  description: z.string().max(600),
  parameters: z.record(z.string(), z.unknown()),
  access: z.enum(['read', 'review']),
});
const result = z.object({
  ok: z.boolean(),
  structuredContent: z.unknown().optional(),
  text: z.string().optional(),
});
type Scope = { threadId: string; projectId: string; requestId: string };
export interface Gateway {
  list(input: Scope & { cursor?: string; limit: number }): Promise<unknown>;
  describe(input: Scope & z.infer<typeof ref>): Promise<unknown>;
  invoke(input: Scope & z.infer<typeof call> & { access: 'read' | 'review' }): Promise<unknown>;
  cancel(input: Scope): Promise<void>;
}
const unavailable = () => ({
  ok: false,
  error: 'MCP unavailable or access changed. Refresh the approved connection list.',
});
function bounded(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value ?? null)) > 1024 * 1024) throw Error();
  return value;
}
export function installGateway(zcc: ZccPluginApi) {
  const lifetime = new AbortController();
  zcc.onDispose(() => lifetime.abort());
  const tools = ['mcp_catalog', 'mcp_read', 'mcp_action'];
  zcc.agents.configure(async (ctx) => ({
    tools:
      ctx.provider?.id === 'zana-harness' &&
      ctx.threadId &&
      ctx.projectId &&
      (await zcc.services.has(gatewayId))
        ? tools
        : [],
  }));
  for (const name of tools) {
    const list = name === 'mcp_catalog',
      read = name === 'mcp_read';
    zcc.agents.registerTool({
      name,
      ...(list || read ? { programNamespace: 'mcp' } : { alwaysListed: true as const }),
      description: list
        ? 'List approved MCP tools for this thread. Follow nextCursor. Use handle and generation together.'
        : read
          ? 'Read structured data through a current read-only MCP handle.'
          : 'Request one reviewed MCP action. Inspect the outcome before repeating an interrupted call.',
      parameters: z.toJSONSchema(list ? cursor : call),
      async execute(input, ctx) {
        const scope = { threadId: ctx.threadId, projectId: ctx.projectId, requestId: randomUUID() };
        const signal = AbortSignal.any([ctx.signal, lifetime.signal, AbortSignal.timeout(30000)]);
        const gateway = zcc.services.use<Gateway>(gatewayId);
        let reject!: (error: Error) => void;
        const stopped = new Promise<never>((_, r) => {
          reject = r;
        });
        const abort = () => {
          void gateway.cancel(scope).catch(() => {});
          reject(Error('Cancelled'));
        };
        const work = async () => {
          signal.throwIfAborted();
          if (!(await zcc.services.has(gatewayId))) return unavailable();
          signal.throwIfAborted();
          if (list) {
            const page = await gateway.list({ ...scope, ...cursor.parse(input), limit: 20 });
            const checked = z
              .strictObject({ tools: z.array(descriptor).max(20), nextCursor: token.nullable() })
              .parse(bounded(page));
            if (new Set(checked.tools.map((t) => t.handle)).size !== checked.tools.length) throw Error();
            return { ok: true, ...checked };
          }
          const args = call.parse(input);
          bounded(args.input);
          const info = descriptor.parse(
            await gateway.describe({ ...scope, handle: args.handle, generation: args.generation }),
          );
          const access = read ? 'read' : 'review';
          if (
            info.access !== access ||
            info.handle !== args.handle ||
            info.generation !== args.generation ||
            !(await zcc.services.has(gatewayId))
          )
            return unavailable();
          signal.throwIfAborted();
          const reply = result.parse(bounded(await gateway.invoke({ ...scope, ...args, access })));
          signal.throwIfAborted();
          if (!reply.ok) return unavailable();
          return {
            ok: true,
            value: reply.structuredContent !== undefined ? reply.structuredContent : (reply.text ?? ''),
          };
        };
        signal.addEventListener('abort', abort, { once: true });
        try {
          return await Promise.race([work(), stopped]);
        } catch {
          return list || read
            ? unavailable()
            : { ok: false, error: 'Action unconfirmed. Inspect the target before retrying.' };
        } finally {
          signal.removeEventListener('abort', abort);
        }
      },
    });
  }
}
