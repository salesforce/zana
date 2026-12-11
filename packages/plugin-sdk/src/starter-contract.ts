/**
 * Conversation starters: suggestions shown under the composer of an empty
 * conversation. Picking one fills the composer with `prompt`; it never sends.
 * A starter can show a live signal (a count or a time) computed when the
 * conversation opens, for example "5 reviews waiting on you".
 */

/** Live context for a starter, e.g. `{ value: '5', label: 'reviews waiting on you' }`. */
export interface PluginStarterSignal {
  /** Short headline, such as a count or a time. Trimmed to 16 characters. */
  value: string;
  /** What the value means. Trimmed to 80 characters. */
  label: string;
  /** Something is waiting on the user. The app marks the card. */
  attention?: boolean;
}

export interface PluginStarterContext {
  /** Project of the conversation, when it has one. */
  projectId: string | null;
  /** Aborted when the host stops waiting (about three seconds). */
  signal: AbortSignal;
}

export interface PluginStarterRegistration {
  /** Unique within this plugin: [a-zA-Z0-9_-]+. */
  id: string;
  /** Imperative label, such as "Catch up on my reviews". */
  title: string;
  /** One line under the title. */
  description?: string;
  /** Text placed in the composer. The user can edit it before sending. */
  prompt: string;
  /** Lucide icon name, such as `GitPullRequest`. */
  icon?: string;
  /** Names of the sources the starter reads, shown on the card ("GitHub"). */
  sources?: readonly string[];
  /**
   * Small mark shown beside the sources, such as the product logo. Only an
   * inline `data:image/svg+xml`, `data:image/png` or `data:image/webp` URI of
   * up to 8 KB is kept; the app never fetches a remote image for a starter.
   */
  logo?: string;
  /** Lower values appear first. Default 100. */
  order?: number;
  /** Return false to hide the starter, for example while a source is disconnected. */
  available?(ctx: PluginStarterContext): boolean | Promise<boolean>;
  /** Live context. Return null to show the starter without a signal. */
  signal?(
    ctx: PluginStarterContext,
  ): PluginStarterSignal | null | undefined | Promise<PluginStarterSignal | null | undefined>;
}

export const STARTER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const STARTER_LOGO_MAX = 8_192;
const LOGO_PATTERN = /^data:image\/(?:svg\+xml|png|webp)(?:;charset=utf-8)?(?:;base64)?,/i;

function logoOf(value: unknown): string {
  return typeof value === 'string' && value.length <= STARTER_LOGO_MAX && LOGO_PATTERN.test(value) ? value : '';
}
const LIMITS = { title: 80, description: 160, prompt: 4000, icon: 64, source: 40, value: 16, label: 80 } as const;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Validates a registration and returns a bounded copy. Throws a plugin-author-facing error. */
export function normalizeStarterRegistration(registration: PluginStarterRegistration): PluginStarterRegistration {
  const id = registration?.id;
  if (typeof id !== 'string' || !STARTER_ID_PATTERN.test(id)) {
    throw new Error(`invalid starter id ${JSON.stringify(id)}; use letters, digits, "-" and "_"`);
  }
  const title = text(registration.title, LIMITS.title);
  const prompt = text(registration.prompt, LIMITS.prompt);
  if (!title || !prompt) throw new Error(`starter "${id}" needs a title and a prompt`);
  for (const key of ['available', 'signal'] as const) {
    if (registration[key] !== undefined && typeof registration[key] !== 'function') {
      throw new Error(`starter "${id}" ${key} must be a function`);
    }
  }
  const description = text(registration.description, LIMITS.description);
  const icon = text(registration.icon, LIMITS.icon);
  const sources = Array.isArray(registration.sources)
    ? registration.sources.map(source => text(source, LIMITS.source)).filter(Boolean).slice(0, 4)
    : [];
  const logo = logoOf(registration.logo);
  const order = typeof registration.order === 'number' && Number.isFinite(registration.order) ? registration.order : 100;
  return {
    id,
    title,
    prompt,
    order,
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    ...(sources.length ? { sources } : {}),
    ...(logo ? { logo } : {}),
    ...(registration.available ? { available: registration.available.bind(registration) } : {}),
    ...(registration.signal ? { signal: registration.signal.bind(registration) } : {}),
  };
}

/** Bounded signal, or null when the plugin returned nothing usable. */
export function normalizeStarterSignal(value: unknown): PluginStarterSignal | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const headline = text(record.value, LIMITS.value);
  const label = text(record.label, LIMITS.label);
  if (!headline || !label) return null;
  return { value: headline, label, ...(record.attention === true ? { attention: true } : {}) };
}
