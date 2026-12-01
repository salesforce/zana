import type { SeatToolCall } from '../launch-provider.js';
import { readCommand, readPaths } from '../seat-tool-input.js';

/**
 * Grok Build `PreToolUse` vocabulary for the Squad seat deny gate (#804, #993).
 *
 * Observed live (grok 2.0.6): shell is `run_terminal_command` (`command`); file changes arrive as `write`
 * and `search_replace` (`file_path`); reads are `read_file` (`target_file`); an MCP call arrives as
 * `<server>__<tool>`, so unlike Cursor's legacy CLI a server-scoped deny can be matched. `write_file`,
 * `apply_patch`, `hashline_edit`, `delete_file`, `str_replace` and `multi_edit` appear in the binary's
 * tool list but were not exercised; they are treated as writes so a deny on writes covers them. A name in
 * none of the sets is denied (the unknown-name rule) and the reason names it.
 */
const WRITE_TOOLS = new Set(['write', 'write_file', 'search_replace', 'apply_patch', 'hashline_edit', 'delete_file', 'str_replace', 'multi_edit']);
const NON_MUTATING = new Set(['read_file', 'hashline_read', 'list_dir', 'grep', 'glob', 'web_fetch', 'web_search', 'todo_write', 'view_image', 'GetDynamicTools']);
const MCP_NAME = /^([^_]+(?:_[^_]+)*?)__(.+)$/;

export function grokSeatToolCall(toolName: string, input: Record<string, unknown>): SeatToolCall | undefined {
  if (toolName === 'run_terminal_command') {
    const command = readCommand(input, ['command']);
    return command === undefined ? undefined : { kind: 'shell', command };
  }
  if (WRITE_TOOLS.has(toolName)) return { kind: 'write', paths: readPaths(input, ['file_path', 'path', 'target_file']) };
  if (NON_MUTATING.has(toolName)) return { kind: 'safe' };
  const mcp = MCP_NAME.exec(toolName);
  if (mcp) return { kind: 'mcp', server: mcp[1]!, tool: mcp[2]! };
  return undefined;
}
