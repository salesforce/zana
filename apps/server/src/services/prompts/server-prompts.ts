import type { LlmPromptEntry, LlmRunResult } from '@zana-ai/zcc-domain/llm';
import { ClaudeCliProvider, CodexProvider, GeminiProvider, LlmService, OpenAiProvider, PromptRegistry, redactTranscript, type CodexPromptClient } from '@zana-ai/zcc-llm';

type RunPrompt = (entry: LlmPromptEntry, vars: Record<string, string>, dedupeKey?: string) => Promise<LlmRunResult>;

export interface ServerPrompts {
  get(id: string): LlmPromptEntry | null;
  /** Run a prompt on the provider chosen for it in Settings → Prompts. */
  run: RunPrompt;
  /** Like {@link run}, for vars holding conversation text: credentials are redacted before they leave the process. */
  runConversation: RunPrompt;
  /** {@link runConversation} for a built-in prompt; `ok: false` when the prompt is missing. */
  runBuiltin(name: string, vars: Record<string, string>, dedupeKey?: string): Promise<LlmRunResult>;
  stop(): void;
}

export interface ServerPromptsDeps {
  userDir: string;
  /** Read per call, so a changed setting applies without a restart. */
  claudeBinary: () => string;
  codex: CodexPromptClient;
  env?: NodeJS.ProcessEnv;
}

/**
 * Prompt registry and providers for the product server. The server has no access to the
 * desktop key store, so OpenAI and Gemini keys come only from the environment.
 */
export function createServerPrompts({ userDir, claudeBinary, codex, env = process.env }: ServerPromptsDeps): ServerPrompts {
  const openAiKey = () => env.OPENAI_API_KEY?.trim() || null;
  const geminiKey = () => env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || null;

  const registry = new PromptRegistry({ userDir });
  registry.start();

  // Providers are registered once with lazy getters: registering per call would change the
  // request identity and stop concurrent identical requests from sharing one paid call.
  // Identity must still change with the credentials, so new work never joins an old call.
  const credentials = () => JSON.stringify([claudeBinary(), openAiKey(), geminiKey()]);
  let current = credentials();
  const service: LlmService = new LlmService(new Map(), () => {
    const next = credentials();
    if (next === current) return;
    current = next;
    service.invalidateProviderIdentity();
  });
  service.setProvider(new ClaudeCliProvider(claudeBinary));
  service.setProvider(new OpenAiProvider(openAiKey));
  service.setProvider(new GeminiProvider(geminiKey));
  service.setProvider(new CodexProvider(codex));

  const run: RunPrompt = (entry, vars, dedupeKey) => service.run(entry, vars, dedupeKey);
  const runConversation: RunPrompt = (entry, vars, dedupeKey) =>
    run(entry, Object.fromEntries(Object.entries(vars).map(([key, value]) => [key, redactTranscript(value)])), dedupeKey);

  return {
    get: (id) => registry.get(id),
    run,
    runConversation,
    runBuiltin: async (name, vars, dedupeKey) => {
      const entry = registry.get(`builtin:${name}`);
      if (!entry) return { ok: false, text: '', error: `no ${name} prompt`, provider: 'claude-cli', ms: 0 };
      return runConversation(entry, vars, dedupeKey);
    },
    stop: () => registry.stop()
  };
}
