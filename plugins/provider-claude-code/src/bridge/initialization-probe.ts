// Adapted from BB da3e60b81d56, initialization-probe.ts; see docs/third-party/BB-LICENSE.
import { claudeChildEnvReport, warnWithheldOnce, withheldProbeNote } from "./child-env.js";
import { idleClaudePrompt, query, type ClaudeQuery } from "./claude-cli-query.js";
import type { ClaudeInitializeResponse } from "./claude-wire-types.js";
import { MissingClaudeCliError } from "./missing-cli-error.js";
import { resolveClaudeCodeExecutable } from "./session-options.js";

/** The bridge env as the CLI gets it, plus the note that tells the user which variables were left out. */
export function probeEnvironment(source: NodeJS.ProcessEnv = process.env): { env: NodeJS.ProcessEnv; note: string } {
  const { env, withheld } = claudeChildEnvReport(source);
  warnWithheldOnce(withheld);
  return { env, note: withheldProbeNote(withheld) };
}

/** Append the withheld-variables note to a probe failure so the user sees it where the failure shows. */
export function annotateProbeError(error: unknown, note: string): unknown {
  if (note === "" || error instanceof MissingClaudeCliError) return error;
  return new Error(`${error instanceof Error ? error.message : String(error)}${note}`);
}

/** Initialize the native CLI without sending a model turn or persisting a conversation.
 * Let it resolve env, apiKeyHelper, config dir, and enterprise gateway settings.
 * Throws {@link MissingClaudeCliError} without spawning anything when no CLI resolves.
 */
export async function withInitializedClaude<T>(
  read: (session: ClaudeQuery, initialization: ClaudeInitializeResponse) => Promise<T>,
  { env = probeEnvironment().env, cwd = process.cwd(), timeoutMs = 7_000 }: {
    env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number;
  } = {},
): Promise<T> {
  const executable = resolveClaudeCodeExecutable({ env });
  if (!executable) {
    throw new MissingClaudeCliError(new Error("claude executable not found"));
  }
  const promptEnd = new AbortController();
  let session: ClaudeQuery | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    session = query({
      prompt: idleClaudePrompt(promptEnd.signal),
      options: {
        cwd, env, persistSession: false,
        settingSources: ["user", "project", "local"],
        pathToClaudeCodeExecutable: executable,
        initializeTimeoutMs: timeoutMs,
      },
    });
    const active = session;
    return await Promise.race([
      active.initializationResult().then((initialization) => read(active, initialization)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Claude readiness check timed out.")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    promptEnd.abort();
    session?.close();
  }
}
