import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { acceptRoute, quotaState } from './quota.js';
import { pins } from './routes.js';
import { grant, renew, revoke, signIns, type Grant } from './chatgpt.js';
import { z } from 'zod';
import { routes, selectRoutes, type RouteContext, type RouteBook } from './routes.js';
import type { PluginStorage, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
import { PROVIDERS, type AccountProvider, type AccountsView } from './account-types.js';

const STORAGE = 'model-accounts.v1';
const aad = Buffer.from('zana-harness/model-accounts/v1');
const keyNames: Record<AccountProvider, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GEMINI_API_KEY',
};

const provider = z.enum(PROVIDERS);
const label = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N} ._@()\-]+$/u);
const apiKey = z
  .string()
  .trim()
  .min(8)
  .max(4096)
  .regex(/^[!-~]+$/u);
const modelId = z
  .string()
  .max(160)
  .regex(/^(openai|anthropic|google)\/[\w.\-]+$/u);
const account = z.strictObject({
  id: z.uuid(),
  provider,
  label,
  key: z
    .string()
    .min(8)
    .max(16384)
    .regex(/^[!-~]+$/),
  fallback: z.uuid().optional(),
  oauth: grant.optional(),
  selected: z.boolean(),
});
const book = z.strictObject({
  revision: z.uuid(),
  accounts: z.array(account).max(24),
  defaultModel: modelId.nullable(),
});
type Book = z.infer<typeof book>;
const envelope = z.strictObject({
  version: z.literal(1),
  iv: z.string().length(16),
  tag: z.string().length(24),
  data: z
    .string()
    .min(1)
    .max(1024 * 1024),
});
const revision = z.union([z.uuid(), z.literal('new')]);
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('fallback'), id: z.uuid(), to: z.uuid().nullable(), revision }),
  z.strictObject({ action: z.literal('add'), revision, provider, label, key: apiKey }),
  z.strictObject({ action: z.literal('select'), revision, id: z.uuid() }),
  z.strictObject({ action: z.literal('remove'), revision, id: z.uuid() }),
  z.strictObject({ action: z.literal('model'), revision, model: modelId.nullable() }),
]);
const unavailable =
  'Protected account storage is unavailable. Unlock the desktop keychain or configure a server API key.';
const stale = 'The accounts changed. Refresh the list before trying again.';

async function withKey<T>(storage: PluginStorage, fn: (key: Uint8Array) => T): Promise<T> {
  const key = await storage.deviceKey();
  try {
    if (key.byteLength !== 32) throw new Error(unavailable);
    return fn(key);
  } finally {
    key.fill(0);
  }
}

async function readBook(storage: PluginStorage): Promise<Book> {
  try {
    const saved = await storage.kv.get<unknown>(STORAGE);
    if (saved === undefined) return { revision: 'new', accounts: [], defaultModel: null };
    const encrypted = envelope.parse(saved);
    return await withKey(storage, (key) => {
      const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'base64'), {
        authTagLength: 16,
      });
      cipher.setAAD(aad);
      cipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
      const bytes = Buffer.concat([cipher.update(encrypted.data, 'base64'), cipher.final()]);
      try {
        return book.parse(JSON.parse(bytes.toString('utf8')));
      } finally {
        bytes.fill(0);
      }
    });
  } catch {
    throw new Error(unavailable);
  }
}

async function persist(storage: PluginStorage, next: Book): Promise<void> {
  try {
    const encrypted = await withKey(storage, (key) => {
      const bytes = Buffer.from(JSON.stringify(book.parse(next)));
      try {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(aad);
        const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
        return envelope.parse({
          version: 1,
          iv: iv.toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
          data: data.toString('base64'),
        });
      } finally {
        bytes.fill(0);
      }
    });
    await storage.kv.set(STORAGE, encrypted);
  } catch {
    throw new Error(unavailable);
  }
}

export function createAccounts(zcc: ZccPluginApi, changed: () => Promise<void> = async () => {}) {
  const storage = zcc.storage;
  let writing: Promise<void> = Promise.resolve();

  const lifetime = new AbortController();
  const refreshing = new Map<string, Promise<void>>();
  const failed = new Set<string>();
  function serialize<T>(action: () => Promise<T>) {
    const job = writing.then(action);
    writing = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  async function savePlan(value: { key: string; oauth: Grant }, signal: AbortSignal, existing?: string) {
    await serialize(async () => {
      const book = await readBook(storage);
      const match = book.accounts.find((a) => a.oauth?.clientId === value.oauth.clientId);
      if (existing) {
        if (!match || match.id !== existing || match.oauth?.subject !== value.oauth.subject)
          throw Error(stale);
        Object.assign(match, value);
        failed.delete(existing);
      } else {
        if (match || book.accounts.length >= 24) throw Error(stale);
        const id = randomUUID();
        book.accounts.push({
          id,
          provider: 'openai',
          label: 'ChatGPT ' + id.slice(0, 6),
          selected: !book.accounts.some((a) => a.provider === 'openai' && a.selected),
          ...value,
        });
      }
      signal.throwIfAborted();
      book.revision = randomUUID();
      await persist(storage, book);
    });
    await changed();
  }
  const login = signIns(savePlan);
  zcc.onDispose(() => {
    login.cancel();
    lifetime.abort();
  });
  async function signIn(raw: unknown) {
    const request = z.strictObject({ id: z.uuid().optional() }).parse(raw);
    const host = await serialize(async () => {
      await withKey(storage, () => true);
      const saved = await storage.kv.get<unknown>('chatgpt.host');
      if (saved !== undefined) return z.uuid().parse(saved);
      const id = randomUUID();
      await storage.kv.set('chatgpt.host', id);
      return id;
    });
    const existing = (await readBook(storage)).accounts.find((a) => a.id === request.id);
    if (request.id && !existing?.oauth) throw Error(stale);
    return login.start(host, existing?.oauth ? { id: existing.id, oauth: existing.oauth } : undefined);
  }
  function status(raw: unknown) {
    const { id, cancel } = z.strictObject({ id: z.uuid(), cancel: z.boolean().optional() }).parse(raw);
    return { status: login.status(id, cancel) };
  }
  async function fresh(id: string, previous: Grant) {
    const running = refreshing.get(id);
    if (running) return running;
    const job = (async () => {
      const live = (await readBook(storage)).accounts.find((a) => a.id === id);
      if (
        !live?.oauth ||
        live.oauth.refresh !== previous.refresh ||
        live.oauth.expires > Date.now() + 120000
      )
        return;
      const value = await renew(previous, lifetime.signal);
      await serialize(async () => {
        const book = await readBook(storage);
        const row = book.accounts.find((a) => a.id === id);
        if (!row?.oauth || row.oauth.refresh !== previous.refresh) throw Error(stale);
        Object.assign(row, value);
        await persist(storage, book);
      });
      failed.delete(id);
    })().finally(() => refreshing.delete(id));
    refreshing.set(id, job);
    return job;
  }

  async function catalog() {
    try {
      const result = await zcc.sdk.providers.models({ providerId: 'zana-harness' });
      if (result.modelLoadError?.code === 'auth_required') return [];
      if (result.modelLoadError) return null;
      return result.models.map((row) => row.model || row.id).filter((id) => modelId.safeParse(id).success);
    } catch {
      return null;
    }
  }

  async function list(): Promise<AccountsView> {
    const saved = await readBook(storage);
    const models = await catalog();
    const canSave = saved.revision !== 'new' || (await withKey(storage, () => true).catch(() => false));
    return {
      revision: saved.revision,
      defaultModel: saved.defaultModel,
      accounts: saved.accounts.map(({ id, provider, label, selected, oauth, fallback }) => ({
        ...(fallback && { fallback }),
        id,
        provider,
        label,
        selected,
        ...(oauth && { subscription: true, needsLogin: failed.has(id) }),
      })),
      models: models ?? [],
      catalogAvailable: models !== null,
      canSave,
    };
  }

  async function update(raw: unknown) {
    const parsed = change.safeParse(raw);
    if (!parsed.success) throw new Error('Check the account label, API key and selected model.');
    const input = parsed.data;
    if (input.action === 'model' && input.model && !(await catalog())?.includes(input.model)) {
      throw new Error('Choose an available model from the server catalog.');
    }
    let removed: Grant | undefined;
    const job = writing.then(async () => {
      const saved = await readBook(storage);
      if (input.revision !== saved.revision) throw new Error(stale);
      if (input.action === 'model') {
        saved.defaultModel = input.model;
      } else if (input.action === 'add') {
        if (saved.accounts.length >= 24) throw new Error('Remove an account before adding another.');
        if (saved.accounts.some((row) => row.key === input.key))
          throw new Error('This API key is already saved.');
        if (
          input.label.includes(input.key) ||
          saved.accounts.some((row) => input.label.includes(row.key)) ||
          /^(sk-|AIza|Bearer )/i.test(input.label)
        )
          throw new Error('Choose a label without credentials.');
        const same = saved.accounts.filter((row) => row.provider === input.provider);
        if (same.some((row) => row.label.toLowerCase() === input.label.toLowerCase()))
          throw new Error('Choose a unique label for this provider.');
        saved.accounts.push({
          id: randomUUID(),
          provider: input.provider,
          label: input.label,
          key: input.key,
          selected: !same.some((row) => row.selected),
        });
      } else {
        const chosen = saved.accounts.find((row) => row.id === input.id);
        if (!chosen) throw new Error(stale);
        if (input.action === 'fallback') {
          if (chosen.oauth || input.to === chosen.id) throw Error(stale);
          if (
            input.to &&
            !saved.accounts.some((a) => a.provider === chosen.provider && !a.oauth && a.id === input.to)
          )
            throw Error(stale);
          chosen.fallback = input.to ?? undefined;
        } else if (input.action === 'remove') {
          for (const item of saved.accounts) if (item.fallback === chosen.id) delete item.fallback;
          removed = chosen.oauth;
          failed.delete(chosen.id);
          saved.accounts = saved.accounts.filter((row) => row.id !== input.id);
          if (chosen.selected && saved.defaultModel?.startsWith(chosen.provider + '/'))
            saved.defaultModel = null;
        } else {
          for (const row of saved.accounts)
            if (row.provider === chosen.provider) row.selected = row.id === chosen.id;
        }
      }
      saved.revision = randomUUID();
      await persist(storage, saved);
    });
    writing = job.catch(() => {});
    await job;
    if (removed)
      return revoke(removed).then(
        () => true,
        () => false,
      );
    return true;
  }

  async function serverEnvironment(context?: RouteContext): Promise<Record<string, string>> {
    if (context?.kind === 'quota')
      return serialize(async (): Promise<Record<string, string>> => {
        const { threadId, projectId, requestId, retryAt, model } = context;
        const match = /^(openai|anthropic|google)\/[a-zA-Z0-9._-]+$/.exec(model);
        if (!match) return {};
        const family = provider.parse(match[1]);
        const bound = pins.parse(await storage.kv.get('thread-account.' + threadId));
        if (bound.projectId !== projectId || bound.explicit?.includes(family)) return {};
        const saved = await readBook(storage);
        const first = saved.accounts.find(
          (a) => a.provider === family && !a.oauth && a.id === bound.accounts[family],
        );
        const next = saved.accounts.find(
          (a) => a.provider === family && !a.oauth && a.id === first?.fallback,
        );
        if (!first || !next) return {};
        const state = quotaState.parse(
          (await storage.kv.get('quota.history')) ?? { cooldown: {}, attempts: [] },
        );
        if (!acceptRoute(state, threadId + '/' + requestId, first.id, next.id, retryAt)) return {};
        await storage.kv.set('quota.history', state);
        return { [keyNames[family]]: next.key, routeLabel: next.label };
      });
    const { saved, available, bound } = await serialize(async () => {
      const saved = await readBook(storage);
      const available = routes.parse(
        saved.accounts.map(({ id, provider, label, selected, oauth }) => ({
          id,
          provider,
          label,
          selected,
          ...(oauth && { models: oauth.models }),
        })),
      );
      let bound: RouteBook | undefined;
      if (context?.kind === 'thread') {
        const key =
          'thread-account.' +
          z
            .string()
            .regex(/^[a-zA-Z0-9_-]{1,256}$/)
            .parse(context.threadId);
        const previous = await storage.kv.get<unknown>(key);
        bound = selectRoutes(previous, context, available);
        if (JSON.stringify(previous) !== JSON.stringify(bound)) await storage.kv.set(key, bound);
      }
      return { saved, available, bound };
    });
    const result: Record<string, string> = {};
    if (context?.kind === 'catalog' && available.length)
      result.ZANA_ACCOUNT_MODEL = JSON.stringify(available);
    if (bound) {
      for (const provider of PROVIDERS) {
        const id = bound.accounts[provider];
        if (id !== 'environment' && !available.some((a) => a.id === id && a.provider === provider)) {
          result[keyNames[provider]] = '';
          if (provider === 'google') result.GOOGLE_API_KEY = '';
        }
      }
      const selected = available.filter((a) => bound.accounts[a.provider] === a.id);
      if (selected.length)
        result.ZANA_ACCOUNT_MODEL = JSON.stringify(selected.map((a) => ({ ...a, selected: true })));
    }
    for (let row of saved.accounts)
      if (bound ? bound.accounts[row.provider] === row.id : row.selected) {
        if (row.oauth) {
          if (row.oauth.expires <= Date.now() + 120000) {
            try {
              await fresh(row.id, row.oauth);
            } catch {
              failed.add(row.id);
              result.OPENAI_API_KEY = '';
              if (bound && context?.kind === 'thread' && context.model?.startsWith('openai/'))
                throw Error('Sign in again');
              continue;
            }
            const latest = (await readBook(storage)).accounts.find(
              (a) => a.id === row.id && (bound ? bound.accounts[a.provider] === a.id : a.selected),
            );
            if (!latest?.oauth) throw Error(stale);
            row = latest;
          }
          result.ZANA_CHATGPT_MODEL = row.oauth!.models.join(',');
        }
        result[keyNames[row.provider]] = row.key;
      }
    if (saved.defaultModel) result.ZANA_HARNESS_MODEL = saved.defaultModel;
    return result;
  }

  return { list, update, serverEnvironment, signIn, status, savePlan };
}
