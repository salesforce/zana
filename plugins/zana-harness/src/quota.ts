import { z } from 'zod';
import type { Provider } from '@earendil-works/pi-ai/models';
export type Rejection = { model: string; retryAt: number | null; provider?: string };
export type RouteReport = { state: 'accepted' | 'refused' | 'unknown'; retryAt: number | null };
export type Replacement = {
  key: string;
  label: string;
  turn?: { signal: AbortSignal; current: () => boolean };
  onResult?: (result: RouteReport) => void;
};
export type RouteAttempt = (refusal: Rejection, signal: AbortSignal) => Promise<Replacement | undefined>;
export const quotaState = z.object({
  cooldown: z.record(z.uuid(), z.number().int().nonnegative()),
  attempts: z
    .array(z.object({ request: z.string(), from: z.uuid(), to: z.uuid(), at: z.number().int() }))
    .max(64),
});
export function acceptRoute(
  state: z.infer<typeof quotaState>,
  request: string,
  from: string,
  to: string,
  retryAt: number | null,
  now = Date.now(),
) {
  if (from === to || state.attempts.some((a) => a.request === request) || Number(state.cooldown[to]) > now)
    return false;
  const retained = Object.entries(state.cooldown)
    .filter(([, end]) => end > now)
    .slice(-46);
  state.cooldown = Object.fromEntries(retained);
  state.cooldown[from] = Math.min(now + 86400000, Math.max(now + 5000, retryAt ?? now + 60000));
  state.cooldown[to] = now + 5000;
  state.attempts = [...state.attempts, { request, from, to, at: now }].slice(-64);
  return true;
}
export function classify(status: number, header: string | null, now = Date.now()) {
  const when =
    header === null ? NaN : /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  return {
    reason: status === 429 ? 'quota' : status === 401 || status === 403 ? 'authorization' : 'unknown',
    retryAt: Number.isSafeInteger(when) && when >= now ? when : null,
  };
}
// Each generation gets exactly one replacement opportunity, only on an
// explicit rejection before the first stream. Never retry a broken stream.
export function quotaFetch(
  model: string,
  attempt: RouteAttempt,
  transport: typeof fetch = fetch,
  provider = 'openai',
  current?: () => string | undefined,
): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return transport(input, init);
    const request = new Request(input, init);
    const url = new URL(request.url);
    const endpoint = url.origin + url.pathname;
    const destination =
      provider === 'openai' && endpoint === 'https://api.openai.com/v1/responses' && !url.search
        ? 'authorization'
        : provider === 'anthropic' &&
            endpoint === 'https://api.anthropic.com/v1/messages' &&
            [...url.searchParams.keys()].every((k) => k === 'beta')
          ? 'x-api-key'
          : provider === 'google' &&
              endpoint ===
                'https://generativelanguage.googleapis.com/v1beta/models/' +
                  model +
                  ':streamGenerateContent' &&
              [...url.searchParams.keys()].every((k) => k === 'alt')
            ? 'x-goog-api-key'
            : undefined;
    const eligible = destination && request.method === 'POST' && request.headers.has(destination);
    if (!eligible || !destination) return transport(input, init);
    const sendWith = (key: string) => {
      const headers = new Headers(request.headers);
      for (const key of [
        'openai-organization',
        'openai-project',
        'authorization',
        'x-api-key',
        'x-goog-api-key',
        'x-goog-user-project',
      ])
        headers.delete(key);
      headers.set(destination, destination === 'authorization' ? 'Bearer ' + key : key);
      return transport(request.url, { ...init, headers, signal: request.signal, redirect: 'error' });
    };
    const active = current?.();
    if (active) return sendWith(active);
    const first = await transport(input, init);
    if (first.status !== 429) return first;
    const signal = request.signal;
    signal.throwIfAborted();
    const { retryAt } = classify(first.status, first.headers.get('retry-after'));
    const next = await attempt({ provider, model, retryAt }, signal).catch(() => undefined);
    if (!next) return first;
    signal.throwIfAborted();
    await first.body?.cancel().catch(() => {});
    try {
      signal.throwIfAborted();
      if (next.turn && (!next.turn.current() || next.turn.signal.aborted)) throw Error('Turn ended');
      const response = await sendWith(next.key);
      const other = classify(response.status, response.headers.get('retry-after')).retryAt;
      next.onResult?.({
        state: response.ok ? 'accepted' : 'refused',
        retryAt: response.status === 429 ? other : null,
      });
      return response;
    } catch {
      next.onResult?.({ state: 'unknown', retryAt: null });
      throw Error('The fallback outcome is unknown. Inspect usage before retrying.');
    }
  };
}

export function routeProvider<T extends Provider>(source: T, route: RouteAttempt): T {
  // Keep follow-up generations after a tool call on the accepted account.
  // The original provider credentials remain unchanged across turns.
  let active: { model: string; key: string; turn: NonNullable<Replacement['turn']> } | undefined;
  const wrap = (id: string, transport: typeof fetch) =>
    quotaFetch(
      id,
      async (info, signal) => {
        const replacement = await route(info, signal);
        const turn = replacement?.turn;
        if (!replacement || !turn) return replacement;
        return {
          ...replacement,
          onResult(result) {
            if (result.state === 'accepted' && !turn.signal.aborted && turn.current()) {
              active = { model: id, key: replacement.key, turn };
              turn.signal.addEventListener(
                'abort',
                () => {
                  if (active?.turn === turn) active = undefined;
                },
                { once: true },
              );
            }
            replacement.onResult?.(result);
          },
        };
      },
      transport,
      source.id,
      () =>
        active?.model === id && active.turn.current() && !active.turn.signal.aborted
          ? active.key
          : undefined,
    );
  const stream = source.stream.bind(source);
  const simple = source.streamSimple.bind(source);
  source.stream = (model, context, options) =>
    stream(
      model,
      context,
      Object.assign({}, options, {
        fetch: wrap(model.id, options?.fetch ?? fetch),
        maxRetries: 0,
      }),
    );
  source.streamSimple = (model, context, options) =>
    simple(model, context, {
      ...options,
      fetch: wrap(model.id, options?.fetch ?? fetch),
      maxRetries: 0,
    });
  return source;
}
