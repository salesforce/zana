import type { SeatToolCall } from '../launch-provider.js';
import type { SeatDenyEntry } from '../../squad-seat-deny.js';
import { readCommand, readPaths } from '../seat-tool-input.js';

/**
 * Cursor `preToolUse` vocabulary for the Squad seat deny gate (#804).
 *
 * Proven by the spikes: shell is `Shell` (`command`, `cwd`, `timeout`); create and edit are both `Write`
 * (`file_path`, `content`); delete is `Delete`; reads are `Read`; Grep and Glob both arrive as `Grep`;
 * an MCP call is `MCP:<tool>` with NO server name. `StrReplace` and `ApplyPatch` were never seen but are
 * treated as writes so a deny on writes still covers them. The remaining read-only names are
 * unverified; a name in none of the sets is denied (the unknown-name rule) and the reason names it.
 */
const WRITE_TOOLS = new Set(['Write', 'Delete', 'StrReplace', 'ApplyPatch', 'EditNotebook']);
const NON_MUTATING = new Set(['Read', 'Grep', 'Glob', 'ReadLints', 'TodoWrite']);
const MCP_PREFIX = 'MCP:';

export function cursorSeatToolCall(toolName: string, input: Record<string, unknown>): SeatToolCall | undefined {
  if (toolName === 'Shell') {
    const command = readCommand(input, ['command']);
    return command === undefined ? undefined : { kind: 'shell', command };
  }
  if (WRITE_TOOLS.has(toolName)) return { kind: 'write', paths: readPaths(input, ['file_path', 'path', 'target_notebook']) };
  if (NON_MUTATING.has(toolName)) return { kind: 'safe' };
  if (toolName.startsWith(MCP_PREFIX) && toolName.length > MCP_PREFIX.length) return { kind: 'mcp', tool: toolName.slice(MCP_PREFIX.length) };
  return undefined;
}

/** Cursor reports no server for an MCP call, so any MCP deny (every one names a server) cannot be expressed. */
export function cursorUnmappableSeatDeny(entry: SeatDenyEntry): string | undefined {
  return entry.kind === 'mcp' ? 'Cursor does not tell the gate which MCP server a call belongs to' : undefined;
}
