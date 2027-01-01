import { z } from 'zod';
import type { Provider } from '@earendil-works/pi-ai/models';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
const preset = { openai: 'gpt-5.4-mini', anthropic: 'claude-sonnet-4-6', google: 'gemini-3.5-flash' };
const rate = z.number().finite().min(0).max(100000);
const entry = z
  .strictObject({
    provider: z.enum(['openai', 'anthropic', 'google']),
    id: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,100}$/),
    name: z.string().regex(/^[\p{L}\p{N} ()._-]{1,80}$/u),
    context: z.int().min(4096).max(4000000),
    output: z.int().min(1).max(400000),
    images: z.boolean(),
    reasoning: z.boolean(),
    retired: z.boolean(),
    cost: z.strictObject({ input: rate, output: rate, cacheRead: rate, cacheWrite: rate }),
  })
  .refine((row) => row.output < row.context && row.id !== preset[row.provider]);
export const overlay = z
  .strictObject({ version: z.literal(1), revision: z.int().positive(), models: z.array(entry).max(48) })
  .refine(
    (x) =>
      new Set(x.models.map((m) => m.provider + '/' + m.id)).size === x.models.length &&
      Buffer.byteLength(JSON.stringify(x)) <= 15000,
  );
const source = z
  .string()
  .max(512)
  .url()
  .refine((text) => {
    try {
      const u = new URL(text);
      return (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        /\.[a-z]{2,}$/i.test(u.hostname) &&
        !u.hostname.endsWith('.localhost')
      );
    } catch {
      return false;
    }
  });
const record = z.strictObject({
  source,
  etag: z.string().max(300).optional(),
  checkedAt: z.int(),
  data: overlay,
});
const key = 'catalog.snapshot.v1';
export function applyCatalog<T extends Provider>(provider: T, raw: string | undefined) {
  if (!raw) return;
  const data = overlay.parse(JSON.parse(raw));
  const models = provider.getModels();
  const all = provider.getAllModels?.() ?? models;
  const base = models.find((m) => m.id === preset[provider.id as keyof typeof preset]);
  if (!base) return;
  const added = data.models
    .filter((m) => m.provider === provider.id && !m.retired && !models.some((x) => x.id === m.id))
    .map((m) => ({
      ...base,
      id: m.id,
      name: m.name,
      contextWindow: m.context,
      maxTokens: m.output,
      input: m.images ? (['text', 'image'] as ('text' | 'image')[]) : (['text'] as 'text'[]),
      reasoning: m.reasoning,
      cost: m.cost,
    }));
  provider.getModels = () => [...models, ...added];
  provider.getAllModels = () => [...all, ...added];
}

export function remoteCatalog(
  zcc: ZccPluginApi,
  settings: ReturnType<ZccPluginApi['settings']['define']>,
  changed: () => Promise<void>,
) {
  let snapshot: z.infer<typeof record> | undefined;
  let current: string | undefined;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0,
    closed = false,
    failed = false;
  let abort: AbortController | undefined;
  const schedule = () => {
    if (!current || closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), (27 + Math.random() * 6) * 60000);
    timer.unref();
  };
  async function fetchCatalog(url: string, epoch: number) {
    const controller = (abort = new AbortController());
    const res = await fetch(url, {
      headers: snapshot?.etag ? { 'If-None-Match': snapshot.etag } : {},
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([AbortSignal.timeout(8000), controller.signal]),
    });
    let next;
    if (res.status === 304 && snapshot) next = { ...snapshot, checkedAt: Date.now() };
    else {
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel();
        throw Error();
      }
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if ((size += value.length) > 65536) throw Error();
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const data = overlay.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (
        snapshot &&
        data.revision <= snapshot.data.revision &&
        JSON.stringify(data) !== JSON.stringify(snapshot.data)
      )
        throw Error();
      next = record.parse({
        source: url,
        etag: res.headers.get('etag') ?? undefined,
        checkedAt: Date.now(),
        data,
      });
    }
    if (epoch !== generation || closed) return;
    await zcc.storage.kv.set(key, next);
    if (epoch !== generation || closed) return;
    const update = snapshot?.data.revision !== next.data.revision;
    snapshot = next;
    failed = false;
    if (update) await changed();
  }
  function refresh() {
    if (!current || closed) return Promise.resolve();
    if (active) return active;
    const epoch = generation;
    active = fetchCatalog(current, epoch)
      .catch(() => {
        if (epoch === generation) failed = true;
      })
      .finally(() => {
        if (epoch === generation) {
          active = undefined;
          schedule();
        }
      });
    return active;
  }
  async function configure(value: unknown) {
    const parsed = source.safeParse(value);
    const next = parsed.success ? parsed.data : undefined;
    if (closed || current === next) return;
    const epoch = ++generation;
    clearTimeout(timer);
    abort?.abort();
    active = undefined;
    failed = false;
    snapshot = undefined;
    current = next;
    if (!current) {
      await changed();
      return;
    }
    const cached = record.safeParse(await zcc.storage.kv.get(key).catch(() => undefined));
    if (epoch !== generation || closed) return;
    if (cached.success && cached.data.source === current) snapshot = cached.data;
    void refresh();
  }
  settings.onChange((v) => {
    void configure(v.catalogUrl).catch(() => {});
  });
  const ready = settings
    .get()
    .then((v) => configure(v.catalogUrl))
    .catch(() => {});
  zcc.onDispose(() => {
    closed = true;
    generation++;
    abort?.abort();
    clearTimeout(timer);
  });
  return {
    async environment(): Promise<Record<string, string>> {
      await ready;
      return snapshot ? { ZANA_CATALOG_MODEL: JSON.stringify(snapshot.data) } : {};
    },
    async status(manual: boolean) {
      await ready;
      if (manual) await refresh();
      return current
        ? {
            source: new URL(current).hostname,
            revision: snapshot?.data.revision ?? null,
            checkedAt: snapshot?.checkedAt ?? null,
            failed,
          }
        : undefined;
    },
  };
}
