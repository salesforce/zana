import type { SeatToolCall } from '../launch-provider.js';
import type { SeatDenyEntry } from '../../squad-seat-deny.js';
import { readCommand } from '../seat-tool-input.js';

/**
 * Codex PreToolUse vocabulary for the Squad seat deny gate (#804).
 *
 * Proven by the spike (`spike2/vocab`): an MCP call arrives as `mcp__<server>__<tool>` and a subagent
 * spawn as `spawn_agent`. Codex's model-facing tool names are `exec_command`, `apply_patch` and
 * `view_image` (rollout logs). NOT proven: the `tool_name` the hook reports for a real model's shell
 * call (the spike used a scripted model). So the shell set below is deliberately wide: every name the
 * Codex binary and its hook docs use for command execution. A name in none of the sets is denied (the
 * unknown-name rule), and the reason names it, so a gap shows up as a denied call, never an open one.
 * The live Squad verification re-checks these names with a real model.
 */
const SHELL_TOOLS = new Set(['Bash', 'shell', 'shell_command', 'exec_command', 'local_shell', 'container.exec', 'unified_exec']);
const PATCH_TOOLS = new Set(['apply_patch', 'Edit', 'Write']);
/** Known not to change files, run commands or reach a server. */
const NON_MUTATING = new Set(['view_image', 'update_plan', 'read_file', 'list_dir', 'grep_files', 'web_search']);
const PATCH_PATH = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
const MCP_NAME = /^mcp__(.+?)__(.+)$/s;

function patchText(input: Record<string, unknown>): string {
  return Object.values(input).filter((value): value is string => typeof value === 'string').join('\n');
}

/** Paths named inside a patch body; undefined when none can be read. */
export function codexPatchPaths(input: Record<string, unknown>): string[] | undefined {
  const paths = [...patchText(input).matchAll(PATCH_PATH)].map((match) => match[1]!.trim());
  return paths.length > 0 ? [...new Set(paths)] : undefined;
}

export function codexSeatToolCall(toolName: string, input: Record<string, unknown>): SeatToolCall | undefined {
  if (SHELL_TOOLS.has(toolName)) {
    const command = readCommand(input, ['command', 'cmd']);
    return command === undefined ? undefined : { kind: 'shell', command };
  }
  if (PATCH_TOOLS.has(toolName)) return { kind: 'write', paths: codexPatchPaths(input) };
  const mcp = toolName.match(MCP_NAME);
  if (mcp) return { kind: 'mcp', server: mcp[1]!, tool: mcp[2]! };
  if (NON_MUTATING.has(toolName)) return { kind: 'safe' };
  return undefined;
}

/** Codex's hook sees shell, patch and MCP calls, so every entry kind the gate parses is expressible. */
export function codexUnmappableSeatDeny(_entry: SeatDenyEntry): string | undefined {
  return undefined;
}
