import type { LlmPromptEntry, LlmProviderId, LlmProviderStatus, LlmRunResult } from '@zana-ai/zcc-domain/llm';
import type { LlmProvider, LlmProviderMap } from './provider.js';
import { createHash } from 'node:crypto';

const DEFAULT_PROVIDER: LlmProviderId = 'claude-cli';

/** Max provider runs in flight at once, process-wide. */
export const DEFAULT_MAX_CONCURRENT_RUNS = 2;
/** Max runs waiting for a slot; beyond this a call fails fast without spawning. */
export const DEFAULT_MAX_QUEUED_RUNS = 20;

/**
 * Counting gate with a bounded FIFO wait queue. `acquire` resolves to an
 * idempotent release function, or `null` when the queue is full (caller must
 * not run). A released slot is handed straight to the next waiter.
 */
export class RunGate {
  private active = 0;
  private readonly waiters: Array<(release: () => void) => void> = [];

  constructor(
    private readonly limit = DEFAULT_MAX_CONCURRENT_RUNS,
    private readonly maxQueue = DEFAULT_MAX_QUEUED_RUNS
  ) {}

  /** Take a free slot synchronously, or `null` when all are busy. */
  tryAcquire(): (() => void) | null {
    if (this.active >= this.limit) return null;
    this.active++;
    return this.makeRelease();
  }

  /** Wait for a slot; resolves `null` at once when the queue is full. */
  acquire(): Promise<(() => void) | null> {
    const free = this.tryAcquire();
    if (free) return Promise.resolve(free);
    if (this.waiters.length >= this.maxQueue) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next(this.makeRelease());
      else this.active--;
    };
  }
}

/**
 * One gate per provider id, shared by every LlmService in the process unless a
 * test injects its own. Keyed so slow HTTP providers (openai/gemini) never queue
 * behind `claude-cli` spawns, which are the ones competing for local quota.
 */
const processRunGates = new Map<LlmProviderId, RunGate>();
function processRunGate(id: LlmProviderId): RunGate {
  let gate = processRunGates.get(id);
  if (!gate) processRunGates.set(id, (gate = new RunGate()));
  return gate;
}

/** Execution policy is supplied by the trusted caller, separately from the on-disk prompt. */
type PromptRun = LlmPromptEntry & { allowTools?: true };

/**
 * Fill `{{var}}` placeholders in a template from a vars map. Unknown
 * placeholders are left as-is (so a missing var is visible, not silently
 * blank). Whitespace inside the braces is tolerated: `{{ prompt }}`. Pure.
 */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : whole
  );
}

/**
 * Provider-agnostic micro-call dispatcher. Turns an {@link LlmPromptEntry} +
 * caller vars into a provider request, runs it, and returns the result. The
 * registry/model knowledge lives here; providers only see primitives.
 *
 * Holds a small in-flight de-dupe keyed by a caller-supplied `dedupeKey` (e.g.
 * a session id) so two rapid triggers for the same target don't double-spawn —
 * the second await joins the first call's promise.
 */
export class LlmService {
  private readonly inFlight = new Map<string, Promise<LlmRunResult>>();
  private providerGeneration = 0;

  constructor(
    private readonly providers: LlmProviderMap,
    private readonly refreshProviderIdentity: () => void = () => {},
    private readonly gate?: RunGate
  ) {}

  /** Register or replace a provider after construction (e.g. config reload). */
  setProvider(provider: LlmProvider): void {
    this.providers.set(provider.id, provider);
    this.providerGeneration++;
  }

  /** Provider config changed. New work must not join an old-provider call. */
  invalidateProviderIdentity(): void {
    this.providerGeneration++;
    this.inFlight.clear();
  }

  /** Hash complete provider request identity; never expose prompt text in keys. */
  requestIdentity(entry: PromptRun, vars: Record<string, string>): string {
    this.refreshProviderIdentity();
    const provider = entry.provider ?? DEFAULT_PROVIDER;
    const payload = JSON.stringify({ generation: this.providerGeneration, provider, model: entry.model,
      allowTools: entry.allowTools,
      system: entry.systemPrompt, user: fillTemplate(entry.userTemplate, vars),
      maxOutputChars: entry.maxOutputChars, timeoutMs: entry.timeoutMs });
    return createHash('sha256').update(payload).digest('hex');
  }

  /**
   * Every registered provider with whether it can run prompts now, and why not.
   * Drives the Settings → Prompts picker. Recomputed on read, so it reflects a
   * key or login added since boot. A failing check reports the provider as unavailable.
   */
  providerStatuses(): Promise<LlmProviderStatus[]> {
    return Promise.all([...this.providers.values()].map(async (provider): Promise<LlmProviderStatus> => {
      if (provider.status) {
        try {
          return { id: provider.id, ...(await provider.status()) };
        } catch (error) {
          console.warn(`[llm] ${provider.id} status check failed: ${error instanceof Error ? error.message : String(error)}`);
          return { id: provider.id, available: false };
        }
      }
      return provider.isConfigured?.() ?? true
        ? { id: provider.id, available: true }
        : { id: provider.id, available: false, reason: 'no-api-key' };
    }));
  }

  /**
   * Run a prompt entry with the given template vars. `dedupeKey`, when set,
   * coalesces concurrent identical calls. Never throws — a missing provider
   * resolves to an `ok:false` result.
   */
  run(
    entry: PromptRun,
    vars: Record<string, string>,
    dedupeKey?: string
  ): Promise<LlmRunResult> {
    const identity = this.requestIdentity(entry, vars);
    const inflightKey = dedupeKey ? `${dedupeKey}:${identity}` : undefined;
    if (inflightKey) {
      const existing = this.inFlight.get(inflightKey);
      if (existing) return existing;
    }

    const providerId = entry.provider ?? DEFAULT_PROVIDER;
    const provider = this.providers.get(providerId);
    if (!provider) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: `no provider registered for '${providerId}'`,
        provider: providerId,
        model: entry.model,
        ms: 0
      });
    }

    const user = fillTemplate(entry.userTemplate, vars);
    const call = this.runGated(provider, providerId, entry, user);

    if (inflightKey) {
      this.inFlight.set(inflightKey, call);
      void call.finally(() => {
        // Only clear if still the same promise (a later call may have replaced it).
        if (this.inFlight.get(inflightKey) === call) this.inFlight.delete(inflightKey);
      });
    }

    return call;
  }

  /** Wait for a slot, run, and release it on every path (settle, reject, throw). */
  private async runGated(
    provider: LlmProvider,
    providerId: LlmProviderId,
    entry: PromptRun,
    user: string
  ): Promise<LlmRunResult> {
    // Fast path keeps the provider call synchronous when a slot is free.
    const gate = this.gate ?? processRunGate(providerId);
    const release = gate.tryAcquire() ?? (await gate.acquire());
    if (!release) {
      return { ok: false, text: '', error: 'llm run queue full', provider: providerId, model: entry.model, ms: 0 };
    }
    try {
      return await provider.run({
        system: entry.systemPrompt,
        user,
        model: entry.model,
        maxOutputChars: entry.maxOutputChars,
        timeoutMs: entry.timeoutMs,
        allowTools: entry.allowTools
      });
    } finally {
      release();
    }
  }
}
