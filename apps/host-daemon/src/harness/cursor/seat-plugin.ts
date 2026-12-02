/**
 * The per-session Cursor plugin that makes a Squad seat work (#804, D1).
 *
 * `--plugin-dir` loads a plugin for one launch without touching `~/.cursor` or the project's `.cursor`.
 * One directory carries all three facets of the seat contract:
 *
 * - `mcp.json`: the zcc-inbox streamable-http server. The credential is the last URL path segment
 *   (`/mcp/<project>/<session>/<hmac>`), not a header, so the URL itself is the secret and the file is
 *   written read-only inside the Zana-owned seat root.
 * - a `sessionStart` hook that prints `{"additional_context": "<persona text>"}` from a file next to it.
 *   Spike result: the text survives `--resume` and `/summarize`. The text is data in a JSON file, never
 *   interpolated into a shell command.
 * - the `preToolUse` gate (same relay as the non-seat gate) that main uses to enforce persona denies.
 *
 * The directory basename is fixed (`zcc-seat`): Cursor derives the model-visible tool name from it
 * (`plugin-zcc-seat-zcc-inbox-<tool>`), so a stable name keeps tool names stable across sessions.
 *
 * Hooks receive the event on stdin, which carries the user's email: no script here logs or stores stdin.
 * Scripts run as `sh "<path>"`, so no file needs an execute bit and every file can stay `0400`.
 */
import type { SeatPluginBundle, SeatPluginInput } from '../launch-provider.js';
import { cursorNativeToolGateCommand, CURSOR_HOOK_TIMEOUT_SEC, type CursorGateFile } from './native-tool-gate.js';

/** Fixed basename of the seat plugin directory (R12). */
export const CURSOR_SEAT_PLUGIN_DIRNAME = 'zcc-seat';
/** The MCP server's name inside the plugin; with the dirname it forms the tool-name prefix. */
export const CURSOR_SEAT_MCP_SERVER_NAME = 'zcc-inbox';

const PERSONA_HOOK_SCRIPT = 'hooks/persona.sh';
const GATE_HOOK_SCRIPT = 'hooks/gate.sh';
const PERSONA_FILE = 'persona.json';

/** Hook command in the spike-proven form: quoted, rooted at the plugin directory. */
function hookCommand(script: string): string {
  return `sh "\${CURSOR_PLUGIN_ROOT}/${script}"`;
}

/** The files of one seat plugin. Which hooks and servers appear depends on which inputs are present. */
export function cursorSeatPluginFiles(input: Pick<SeatPluginInput, 'nativeToolUrl' | 'mcpUrl' | 'personaText' | 'remote'>): CursorGateFile[] {
  const hooks: Record<string, unknown[]> = {};
  const files: CursorGateFile[] = [];
  if (input.personaText) {
    hooks.sessionStart = [{ type: 'command', command: hookCommand(PERSONA_HOOK_SCRIPT), timeout: CURSOR_HOOK_TIMEOUT_SEC }];
    // The hook runs from the plugin directory; it reads the sibling file by the script's own location.
    files.push({ path: PERSONA_HOOK_SCRIPT, contents: 'cat "$(dirname "$0")/../' + PERSONA_FILE + '"\n' });
    files.push({ path: PERSONA_FILE, contents: JSON.stringify({ additional_context: input.personaText }) });
  }
  if (input.nativeToolUrl) {
    hooks.preToolUse = [{ type: 'command', command: hookCommand(GATE_HOOK_SCRIPT), timeout: CURSOR_HOOK_TIMEOUT_SEC, failClosed: true }];
    // On a remote host every tool call refreshes the directory's timestamp, so the 24h remote sweep only
    // removes an idle or orphaned seat (owner-only utimes works on a 0500 directory).
    const refresh = input.remote ? 'touch "$(dirname "$0")/.." 2>/dev/null\n' : '';
    files.push({ path: GATE_HOOK_SCRIPT, contents: `${refresh}${cursorNativeToolGateCommand(input.nativeToolUrl)}\n` });
  }
  if (input.mcpUrl) {
    files.push({
      path: 'mcp.json',
      contents: JSON.stringify({ mcpServers: { [CURSOR_SEAT_MCP_SERVER_NAME]: { url: input.mcpUrl } } })
    });
  }
  const hasHooks = Object.keys(hooks).length > 0;
  if (hasHooks) files.push({ path: 'hooks/hooks.json', contents: JSON.stringify({ version: 1, hooks }) });
  files.unshift({
    path: '.cursor-plugin/plugin.json',
    contents: JSON.stringify({
      name: CURSOR_SEAT_PLUGIN_DIRNAME,
      version: '1.0.0',
      description: 'Per-session Squad seat plugin. Generated; do not edit.',
      ...(input.mcpUrl ? { mcpServers: './mcp.json' } : {}),
      ...(hasHooks ? { hooks: './hooks/hooks.json' } : {})
    })
  });
  return files;
}

/**
 * Argv that loads the seat plugin. `--trust` is mandatory (an untrusted workspace cannot run at all) and
 * is only ever passed for a seat in a registered Project. `--force` rides the profile's own base args.
 * `--approve-mcps` is never passed: it would also load the repository's own `.cursor/mcp.json`.
 */
export function cursorSeatPluginArgs(dir: string): string[] {
  return ['--plugin-dir', dir, '--trust'];
}

export function cursorSeatPlugin(input: SeatPluginInput): SeatPluginBundle | null {
  if (!input.mcpUrl && !input.nativeToolUrl && !input.personaText) return null;
  return { dirName: CURSOR_SEAT_PLUGIN_DIRNAME, files: cursorSeatPluginFiles(input), args: cursorSeatPluginArgs };
}
