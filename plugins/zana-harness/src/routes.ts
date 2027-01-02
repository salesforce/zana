import { z } from 'zod';
import { PROVIDERS } from './account-types.js';
import type { AccountProvider } from './account-types.js';

export type RouteContext =
  | {
      kind: 'quota';
      threadId: string;
      projectId: string;
      requestId: string;
      model: string;
      retryAt: number | null;
    }
  | { kind: 'catalog' }
  | { kind: 'thread'; projectId: string; threadId: string; model?: string };
const provider = z.enum(PROVIDERS);
const slug = z.string().regex(/^[\w.-]{1,128}$/);
export const routes = z
  .array(
    z.strictObject({
      id: z.uuid(),
      label: z.string().min(1).max(64),
      provider,
      selected: z.boolean(),
      models: z.array(slug).max(256).optional(),
    }),
  )
  .max(24);
export const pins = z.strictObject({
  projectId: z.string(),
  explicit: z.array(provider).optional(),
  accounts: z.partialRecord(provider, z.union([z.uuid(), z.literal('environment')])),
});
export type RouteBook = z.infer<typeof pins>;
export function qualify(raw: string | undefined) {
  if (!raw || raw === 'default') return;
  const [, name, model, id] = /^([a-z]+)\/([\w.-]+)(?:@([\w-]+))?$/.exec(raw) ?? [];
  return {
    provider: provider.parse(name),
    model: slug.parse(model),
    id: id === undefined ? undefined : z.uuid().parse(id),
  };
}
export function selectRoutes(
  previous: unknown,
  ctx: Extract<RouteContext, { kind: 'thread' }>,
  available: z.infer<typeof routes>,
) {
  const book: RouteBook =
    previous === undefined ? { projectId: ctx.projectId, accounts: {} } : pins.parse(previous);
  if (book.projectId !== ctx.projectId) throw Error('Wrong project');
  const target = qualify(ctx.model);
  for (const p of PROVIDERS) {
    if (target?.provider === p && target.id) {
      const chosen = available.find((a) => a.provider === p && a.id === target.id);
      if (!chosen || (chosen.models && !chosen.models.includes(target.model)))
        throw Error('Unavailable account or model');
      book.accounts[p] = chosen.id;
      book.explicit = [...new Set([...(book.explicit ?? []), p])];
    } else if (!book.accounts[p]) {
      book.accounts[p] = available.find((a) => a.provider === p && a.selected)?.id ?? 'environment';
    }
  }
  if (
    target &&
    book.accounts[target.provider] !== 'environment' &&
    !available.some((a) => a.id === book.accounts[target.provider] && a.provider === target.provider)
  )
    throw Error('Choose another account');
  return book;
}
export function accountModel(id: string, account: string) {
  return id + '@' + account;
}
export function isEligible(
  account: { provider: AccountProvider; models?: string[] },
  providerId: string,
  model: string,
) {
  return account.provider === providerId && (!account.models || account.models.includes(model));
}
