import type { SeatToolCall, SeatToolContext } from '../launch-provider.js';
import type { SeatDenyEntry } from '../../squad-seat-deny.js';
import { sanitizeMcpName } from '../../squad-seat-deny.js';
import { readCommand, readPaths } from '../seat-tool-input.js';

/**
 * OpenCode `tool.execute.before` vocabulary for the Squad seat deny gate (#804).
 *
 * Proven by the spike: shell is `bash` (`command`); an MCP call arrives as `<server>_<tool>` with an
 * empty input. File tools are OpenCode's built-in names (`write`, `edit`, `patch`, `apply_patch`,
 * `multiedit`), not all re-verified. A joined MCP name is ambiguous (server and tool both contain
 * underscores), so a call is read as MCP only when it starts with the `<server>_` of a server the seat
 * is known to run: the seat's own `zcc-inbox` plus the persona's `mcpServers` allowlist. Any other name
 * is denied (the unknown-name rule). A deny entry matches by that same exact `<server>_` prefix.
 */
const SHELL_TOOLS = new Set(['bash']);
const WRITE_TOOLS = new Set(['write', 'edit', 'patch', 'apply_patch', 'multiedit']);
/** Known not to change files, run commands or reach a server. */
const NON_MUTATING = new Set(['read', 'glob', 'grep', 'list', 'webfetch', 'websearch', 'todoread', 'todowrite', 'question']);
/** The server every seat runs, and so the one MCP prefix always readable. */
const SEAT_MCP_SERVER = 'zcc-inbox';

export function openCodeSeatToolCall(toolName: string, input: Record<string, unknown>, context?: SeatToolContext): SeatToolCall | undefined {
  if (SHELL_TOOLS.has(toolName)) {
    const command = readCommand(input, ['command']);
    return command === undefined ? undefined : { kind: 'shell', command };
  }
  if (WRITE_TOOLS.has(toolName)) return { kind: 'write', paths: readPaths(input, ['filePath', 'file_path', 'path']) };
  if (NON_MUTATING.has(toolName)) return { kind: 'safe' };
  const servers = [SEAT_MCP_SERVER, ...(context?.mcpServers ?? [])];
  if (servers.some((server) => toolName.startsWith(`${sanitizeMcpName(server)}_`))) return { kind: 'mcp', qualifiedName: toolName };
  return undefined;
}

/** Every entry kind the gate parses is expressible: MCP denies match by the exact `<server>_` prefix. */
export function openCodeUnmappableSeatDeny(_entry: SeatDenyEntry): string | undefined {
  return undefined;
}
