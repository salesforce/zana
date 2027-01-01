import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createProvider } from '@earendil-works/pi-ai/models';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
import type { RouteContext } from './routes.js';

const serviceId = 'zana-account-pool';
const slug = z.string().regex(/^[\w.-]{1,128}$/);
const origin = z
  .string()
  .url()
  .refine((v) => {
    try {
      const u = new URL(v);
      return (
        u.protocol === 'https:' &&
        u.origin === v &&
        u.hostname.includes('.') &&
        /\.[a-z]{2,}$/i.test(u.hostname) &&
        !u.hostname.endsWith('.localhost')
      );
    } catch {
      return false;
    }
  });
const listing = z.strictObject({
  version: z.literal(1),
  origin,
  models: z.array(slug).min(1).max(100),
  generation: z.string().regex(/^[\w-]{1,64}$/),
});
const lease = listing.extend({
  session: z.uuid(),
  token: z.string().regex(/^[!-~]{16,4096}$/),
  expires: z.int().positive(),
});
export interface PoolService {
  catalog(input: { version: 1 }): Promise<unknown>;
  acquire(input: {
    version: 1;
    model: string;
    session: string;
    projectId: string;
    threadId: string;
  }): Promise<unknown>;
}
type Client = Pick<ZccPluginApi, 'services' | 'storage'>;
export function poolRoutes(zcc: Client) {
  const locks = new Map<string, Promise<z.infer<typeof lease>>>();
  const cache = new Map<string, z.infer<typeof lease>>();
  async function resolve(ctx: RouteContext, approval: string): Promise<Record<string, string>> {
    if (ctx.kind === 'quota') return {};
    const selected = ctx.kind === 'thread' && ctx.model?.startsWith('pool/');
    if (ctx.kind === 'thread' && !selected) return {};
    const unavailable = () => {
      if (selected) throw Error('Reconnect the approved pool or select a direct account.');
      return {};
    };
    if (!origin.safeParse(approval).success || !(await zcc.services.has(serviceId))) {
      cache.clear();
      return unavailable();
    }
    const pool = zcc.services.use<PoolService>(serviceId);
    const catalog = listing.parse(await pool.catalog({ version: 1 }));
    if (catalog.origin !== approval) return unavailable();
    if (ctx.kind === 'catalog') return { ZANA_POOL_MODEL: JSON.stringify(catalog) };
    const model = slug.parse(ctx.model!.slice(5));
    if (!catalog.models.includes(model)) return unavailable();
    const key = JSON.stringify([ctx.projectId, ctx.threadId, model, catalog.origin, catalog.generation]);
    const current = cache.get(key);
    const get = async () => {
      const storageKey = 'pool.session.' + ctx.threadId;
      const old = await zcc.storage.kv.get<unknown>(storageKey);
      const bind =
        old === undefined
          ? { session: randomUUID(), projectId: ctx.projectId }
          : z.strictObject({ session: z.uuid(), projectId: z.literal(ctx.projectId) }).parse(old);
      if (!old) await zcc.storage.kv.set(storageKey, bind);
      const result = lease.parse(
        await pool.acquire({
          version: 1,
          model,
          session: bind.session,
          projectId: ctx.projectId,
          threadId: ctx.threadId,
        }),
      );
      if (
        result.session !== bind.session ||
        result.generation !== catalog.generation ||
        result.origin !== approval ||
        !result.models.includes(model) ||
        result.expires < Date.now() + 30000 ||
        result.expires > Date.now() + 3600000 ||
        !(await zcc.services.has(serviceId))
      )
        throw Error('Invalid pool route');
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
      return result;
    };
    if (!current || current.expires <= Date.now() + 30000) {
      if (!locks.has(key))
        locks.set(
          key,
          get().finally(() => locks.delete(key)),
        );
    }
    const route = await (locks.get(key) ?? current!);
    const { token, ...meta } = route;
    return { ZANA_POOL_API_KEY: token, ZANA_POOL_MODEL: JSON.stringify({ ...meta, models: [model] }) };
  }
  return async (ctx: RouteContext, approval: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        resolve(ctx, approval),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error()), 5000);
        }),
      ]);
    } catch {
      if (ctx.kind === 'thread' && ctx.model?.startsWith('pool/')) throw Error('Account pool unavailable');
      return {};
    } finally {
      clearTimeout(timer);
    }
  };
}
const routeInfo = listing.extend({ session: z.uuid().optional(), expires: z.int().positive().optional() });
export function poolProvider(raw: string, token: string | undefined) {
  const info = routeInfo.parse(JSON.parse(raw));
  const source = openaiProvider();
  const baseUrl = info.origin + '/v1';
  const rows = source
    .getModels()
    .filter((m) => info.models.includes(m.id) && m.api === 'openai-responses')
    .map((m) => ({ ...m, provider: 'pool', name: m.name + ' · Account pool', baseUrl }));
  const provider = createProvider({
    id: 'pool',
    name: 'Account pool',
    baseUrl,
    models: rows,
    api: openAIResponsesApi(),
    auth: {
      apiKey: {
        name: 'Pool lease',
        async resolve() {
          if (!token || !info.session || !info.expires || info.expires <= Date.now()) return undefined;
          return { auth: { apiKey: token }, source: 'pool' };
        },
      },
    },
  });
  const onlyPool: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    if (
      !info.session ||
      !info.expires ||
      info.expires <= Date.now() ||
      !token ||
      req.url !== baseUrl + '/responses' ||
      req.method !== 'POST'
    )
      throw Error('Unavailable pool route');
    const headers = new Headers({
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
      'session-id': info.session,
      accept: 'text/event-stream',
    });
    return fetch(new Request(req, { headers, redirect: 'error' }));
  };
  const simple = provider.streamSimple.bind(provider),
    stream = provider.stream.bind(provider);
  provider.streamSimple = (m, c, opt) => simple(m, c, { ...opt, fetch: onlyPool, maxRetries: 0 });
  provider.stream = (m, c, opt) => stream(m, c, Object.assign({}, opt, { fetch: onlyPool, maxRetries: 0 }));
  return provider;
}
