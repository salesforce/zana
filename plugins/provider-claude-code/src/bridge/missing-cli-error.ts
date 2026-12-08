const MISSING_CLAUDE_CLI_GUIDANCE =
  "ZCC could not find the Claude Code CLI on this machine. Install Claude Code (https://claude.com/claude-code), or set ZCC_CLAUDE_CODE_EXECUTABLE to the full path of the claude binary, then restart ZCC.";

/**
 * Thrown when no `claude` executable resolves or the spawn reports ENOENT, or
 * (with a specific message) when the resolved file cannot be started.
 */
export class MissingClaudeCliError extends Error {
  constructor(cause: Error, message: string = MISSING_CLAUDE_CLI_GUIDANCE) {
    super(message, { cause });
    this.name = "MissingClaudeCliError";
  }
}

export function isMissingClaudeCliMessage(message: string): boolean {
  return message === MISSING_CLAUDE_CLI_GUIDANCE;
}

/** The resolved file exists but the OS refused to start it (EINVAL, EACCES). */
export function unstartableClaudeCliGuidance(command: string, code: string): string {
  return `ZCC found ${command} but could not start it (${code}). On Windows a claude.cmd or .bat shim cannot be started directly: set ZCC_CLAUDE_CODE_EXECUTABLE to the full path of claude.exe, or install the native Claude Code build (https://claude.com/claude-code), then restart ZCC.`;
}

export function missingClaudeCliGuidance(): string {
  return MISSING_CLAUDE_CLI_GUIDANCE;
}

function isMissingClaudeCliError(error: unknown): error is Error {
  return (
    error instanceof MissingClaudeCliError ||
    (error instanceof Error && isMissingClaudeCliMessage(error.message))
  );
}

/** Session start: a plain error carrying the install guidance. */
export function translateMissingClaudeCliError(error: unknown): unknown {
  if (isMissingClaudeCliError(error)) {
    return new Error(error.message, { cause: error });
  }
  return error;
}

/** Model catalog: the typed error the bridge maps to a not-installed result. */
export function translateMissingClaudeCliCatalogError(error: unknown): unknown {
  if (error instanceof MissingClaudeCliError) return error;
  if (isMissingClaudeCliError(error)) return new MissingClaudeCliError(error);
  return error;
}
