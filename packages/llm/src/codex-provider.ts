import type { LlmProviderStatus, LlmRunResult } from '@zana-ai/zcc-domain/llm';
import type { LlmProvider, LlmRunRequest } from './provider.js';
import { resolveModelAlias } from './model-aliases.js';

const DEFAULT_TIMEOUT_MS = 30_000;
/** Upper bound accepted by the host's `codex.inference.complete` command. */
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_CHARS = 2_000;
const OUTPUT_RULE = 'Put the complete answer in the JSON field "text".';

/** The host accepts whole milliseconds only, while a prompt file or the editor can hold any positive number. */
function hostTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(value), 1), MAX_TIMEOUT_MS);
}

/** One text completion on the Codex login of this computer's host. Rejects on failure. */
export interface CodexPromptClient {
  complete(request: { model: string; instructions: string; prompt: string; timeoutMs: number }): Promise<string>;
  status(): Promise<Omit<LlmProviderStatus, 'id'>>;
}

/**
 * Runs a micro-call on the user's Codex login. The host sends one HTTP request with no tools and
 * starts no CLI, so prompt text cannot reach files, MCP servers or hooks. It never falls back to an
 * API key from the environment or to another provider.
 */
export class CodexProvider implements LlmProvider {
  readonly id = 'codex' as const;

  constructor(private readonly client: CodexPromptClient) {}

  status(): Promise<Omit<LlmProviderStatus, 'id'>> {
    return this.client.status();
  }

  async run(req: LlmRunRequest): Promise<LlmRunResult> {
    const startedAt = Date.now();
    const timeoutMs = hostTimeoutMs(req.timeoutMs);
    const model = resolveModelAlias(this.id, req.model?.trim() || 'haiku')!;
    const result = (outcome: { ok: true; text: string } | { ok: false; text: ''; error: string }): LlmRunResult => ({
      ...outcome, provider: this.id, model, ms: Date.now() - startedAt
    });
    if (req.signal?.aborted) return result({ ok: false, text: '', error: 'aborted' });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    // The host applies the same timeout, including its credential read, so it sends nothing after it.
    // It has no cancel command: after an abort, a request already on its way ends there and is dropped.
    const stopped = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
      onAbort = () => reject(new Error('aborted'));
      req.signal?.addEventListener('abort', onAbort);
    });
    try {
      const text = await Promise.race([
        this.client.complete({
          model,
          instructions: [req.system.trim(), OUTPUT_RULE].filter(Boolean).join('\n\n'),
          prompt: req.user,
          timeoutMs
        }),
        stopped
      ]);
      return result({ ok: true, text: text.trim().slice(0, req.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS) });
    } catch (error) {
      return result({ ok: false, text: '', error: error instanceof Error ? error.message : String(error) });
    } finally {
      clearTimeout(timer);
      if (onAbort) req.signal?.removeEventListener('abort', onAbort);
    }
  }
}
