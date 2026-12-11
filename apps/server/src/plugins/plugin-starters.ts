import { normalizeStarterSignal } from '@zana-ai/zcc-plugin-sdk/internal/host-policy';
import type { PluginStarterRegistration, PluginStarterSignal } from '@zana-ai/zcc-plugin-sdk/server';

/** One starter as the app receives it. `key` is unique across plugins. */
export interface ConversationStarterRow {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  description?: string;
  prompt: string;
  icon?: string;
  /** Inline image URI, validated at registration. */
  logo?: string;
  sources: string[];
  order: number;
  signal: PluginStarterSignal | null;
}

export interface StarterSource {
  pluginId: string;
  starters: readonly PluginStarterRegistration[];
}

export const STARTER_DEADLINE_MS = 3_000;
export const STARTER_CACHE_TTL_MS = 60_000;
export const STARTER_CACHE_MAX = 500;
export const STARTER_LIST_MAX = 12;

interface Evaluation {
  registration: PluginStarterRegistration;
  at: number;
  result: Promise<{ available: boolean; signal: PluginStarterSignal | null }>;
}

/** Runs a plugin callback against one shared deadline; the abort reaches the plugin. */
async function bounded<T>(
  run: (signal: AbortSignal) => T | Promise<T>,
  signal: AbortSignal,
  timeoutMs: number
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => run(signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('starter timed out')), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Evaluates registered starters for an empty conversation. Each starter's
 * `available` and `signal` share one deadline. A failed or late `available`
 * hides the starter; a failed or late `signal` keeps it without live context.
 * Results are cached per project for a minute, concurrent requests share one
 * evaluation, and the cache is bounded.
 */
export function createStarterEvaluator(options: {
  now?: () => number;
  timeoutMs?: number;
  ttlMs?: number;
  maxEntries?: number;
  onError?: (pluginId: string, starterId: string, error: unknown) => void;
} = {}) {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? STARTER_DEADLINE_MS;
  const ttlMs = options.ttlMs ?? STARTER_CACHE_TTL_MS;
  const maxEntries = options.maxEntries ?? STARTER_CACHE_MAX;
  const cache = new Map<string, Evaluation>();

  function evaluate(pluginId: string, registration: PluginStarterRegistration, projectId: string | null) {
    const controller = new AbortController();
    const ctx = { projectId, signal: controller.signal };
    const fail = (error: unknown) => { options.onError?.(pluginId, registration.id, error); };
    const deadline = setTimeout(() => controller.abort(), timeoutMs);
    return (async () => {
      try {
        if (registration.available) {
          const available = await bounded(() => registration.available!(ctx), controller.signal, timeoutMs)
            .catch((error: unknown) => { fail(error); return false; });
          if (!available) return { available: false, signal: null };
        }
        if (!registration.signal) return { available: true, signal: null };
        const raw = await bounded(() => registration.signal!(ctx), controller.signal, timeoutMs)
          .catch((error: unknown) => { fail(error); return null; });
        return { available: true, signal: normalizeStarterSignal(raw) };
      } finally {
        clearTimeout(deadline);
        controller.abort();
      }
    })();
  }

  function remember(key: string, entry: Evaluation) {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  async function list(args: {
    sources: readonly StarterSource[];
    projectId: string | null;
    refresh?: boolean;
  }): Promise<ConversationStarterRow[]> {
    const at = now();
    const pending = args.sources.flatMap(({ pluginId, starters }) => starters.map(async (registration) => {
      const key = JSON.stringify([pluginId, registration.id, args.projectId]);
      let entry = cache.get(key);
      if (args.refresh || !entry || entry.registration !== registration || at - entry.at >= ttlMs) {
        entry = { registration, at, result: evaluate(pluginId, registration, args.projectId) };
        remember(key, entry);
      }
      const { available, signal } = await entry.result;
      if (!available) return null;
      const row: ConversationStarterRow = {
        key: `${pluginId}:${registration.id}`,
        pluginId,
        id: registration.id,
        title: registration.title,
        prompt: registration.prompt,
        sources: [...(registration.sources ?? [])],
        order: registration.order ?? 100,
        signal,
        ...(registration.description ? { description: registration.description } : {}),
        ...(registration.icon ? { icon: registration.icon } : {}),
        ...(registration.logo ? { logo: registration.logo } : {})
      };
      return row;
    }));
    const rows = (await Promise.all(pending)).filter((row): row is ConversationStarterRow => row !== null);
    rows.sort((left, right) => left.order - right.order || left.key.localeCompare(right.key));
    return rows.slice(0, STARTER_LIST_MAX);
  }

  return { list, clear: () => cache.clear(), size: () => cache.size };
}
