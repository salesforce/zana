/**
 * Squad seat delivery for the Grok Build engine (#804, #993). Shared by the `grok` harness and by
 * `cursor-agent` when that command is Grok Build.
 *
 * Proven live on grok 2.0.6 (a spike, not assumptions):
 * - `--plugin-dir` loads only a plugin's HOOKS (it prints "MCP servers do not load"), so the gate is a
 *   Claude-shaped `PreToolUse` matcher group in the seat plugin.
 * - MCP and persona come another way. A `GROK_CONFIG` overlay drops `mcp_servers` by design, and a
 *   `.mcp.json` in the cwd would be shared by every seat of a Squad (each needs its own credential), so each
 *   seat gets its own `GROK_HOME` whose `config.toml` holds the zcc-inbox server. Persona text rides
 *   `--rules`, re-sent on every launch, which makes it survive `--resume`.
 * - The seat home shares the real login: `auth.json` and its two lock files are symlinks, so a token
 *   refresh keeps a single lock. A seat launched near token expiry is refused instead, because a refresh
 *   could rotate the refresh token away from the real login.
 *
 * Remote hosts are not delivered yet: the remote install has no per-seat home, so `cursor-agent` on a
 * remote Grok Build is refused by the install's engine check.
 */
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HOOK_TIMEOUT_SEC, RELAY_BACKSTOP_SEC } from '@zana-ai/zcc-domain/native-tool-policy-budget';
import type { SeatPluginBundle, SeatPluginInput } from '../launch-provider.js';
import { NATIVE_TOOL_RELAY_UNREACHABLE, nativeToolReplyClassifier } from '../native-tool-relay.js';
import { shellQuote } from '../shell-quote.js';

export const GROK_SEAT_PLUGIN_DIRNAME = 'zcc-seat';
export const GROK_SEAT_MCP_SERVER_NAME = 'zcc-inbox';
/** A seat launched with less login time left than this is refused (a refresh could rotate the refresh token). */
export const GROK_AUTH_MIN_REMAINING_MS = 48 * 60 * 60 * 1000;
const SEAT_HOME_DIRNAME = 'grok-home';
const SHARED_AUTH_FILES = ['auth.json', 'auth.json.lock', 'auth.json.commit.lock'] as const;

/** Hook command: relay to main's native-tool route; allow prints `{}`, a deny prints the route's own Claude-shaped reply. */
export function grokNativeToolGateCommand(nativeToolUrl: string): string {
  return `ZCC_IN=$(cat); OUT=$(printf '%s' "$ZCC_IN" | curl --fail -s -m ${RELAY_BACKSTOP_SEC} -X POST --data-binary @- ${shellQuote(nativeToolUrl)} 2>/dev/null); STATUS=$?; ` +
    nativeToolReplyClassifier() +
    `case "$KIND" in allow) printf '%s' '{}';; deny) printf '%s' "$OUT";; *) printf '%s' ${shellQuote(NATIVE_TOOL_RELAY_UNREACHABLE)};; esac; exit 0`;
}

export function grokSeatPluginFiles(input: Pick<SeatPluginInput, 'nativeToolUrl'>): Array<{ path: string; contents: string }> {
  const files = [{
    path: '.claude-plugin/plugin.json',
    contents: JSON.stringify({ name: GROK_SEAT_PLUGIN_DIRNAME, version: '1.0.0', description: 'Per-session Squad seat plugin. Generated; do not edit.' })
  }];
  if (input.nativeToolUrl) {
    files.push({ path: 'hooks/gate.sh', contents: `${grokNativeToolGateCommand(input.nativeToolUrl)}\n` });
    files.push({
      path: 'hooks/hooks.json',
      contents: JSON.stringify({
        hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: 'sh "${GROK_PLUGIN_ROOT}/hooks/gate.sh"', timeout: HOOK_TIMEOUT_SEC, failClosed: true }] }] }
      })
    });
  }
  return files;
}

/** Why the shared login cannot carry a seat, or undefined. Pure over the parsed `auth.json` text. */
export function grokAuthRefusal(authJson: string | undefined, nowMs: number): string | undefined {
  if (authJson === undefined) return 'Grok Build is not signed in on this machine; run `cursor-agent login` and relaunch the seat';
  let parsed: unknown;
  try { parsed = JSON.parse(authJson); } catch { return 'the Grok Build login file is unreadable; run `cursor-agent login` and relaunch the seat'; }
  const expiries = Object.values((parsed ?? {}) as Record<string, { expires_at?: unknown }>)
    .map((entry) => (typeof entry?.expires_at === 'string' ? Date.parse(entry.expires_at) : NaN))
    .filter((ms) => !Number.isNaN(ms));
  if (expiries.length === 0) return undefined;
  if (Math.max(...expiries) - nowMs < GROK_AUTH_MIN_REMAINING_MS) {
    return 'the Grok Build login expires within 48 hours; run `cursor-agent login` and relaunch the seat so a token refresh cannot rotate it mid-run';
  }
  return undefined;
}

/**
 * Create the seat's own Grok home inside its seat root: `config.toml` with the zcc-inbox server, and
 * symlinks to the real login. Returns the env that points Grok at it. Throws a refusal naming the cause.
 */
export function prepareGrokSeatHome(root: string, input: Pick<SeatPluginInput, 'mcpUrl'>, env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now()): { env: Record<string, string> } {
  const realHome = env.GROK_HOME && env.GROK_HOME.length > 0 ? env.GROK_HOME : join(homedir(), '.grok');
  const authPath = join(realHome, 'auth.json');
  let authText: string | undefined;
  try { authText = readFileSync(authPath, 'utf8'); } catch { authText = undefined; }
  const refusal = grokAuthRefusal(authText, nowMs);
  if (refusal) throw new Error(refusal);
  const home = join(root, SEAT_HOME_DIRNAME);
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  for (const name of SHARED_AUTH_FILES) {
    const target = join(realHome, name);
    // The lock files are created by Grok on first use; a link to a missing target is created through.
    symlinkSync(target, join(home, name));
  }
  if (input.mcpUrl) {
    writeFileSync(join(home, 'config.toml'), `[mcp_servers.${GROK_SEAT_MCP_SERVER_NAME}]\nurl = ${JSON.stringify(input.mcpUrl)}\n`, { mode: 0o600, flag: 'wx' });
  }
  return { env: { GROK_HOME: home } };
}

export function grokSeatPlugin(input: SeatPluginInput): SeatPluginBundle | null {
  if (!input.mcpUrl && !input.nativeToolUrl && !input.personaText) return null;
  return {
    dirName: GROK_SEAT_PLUGIN_DIRNAME,
    files: grokSeatPluginFiles(input),
    args: (dir) => ['--plugin-dir', dir, '--trust', ...(input.personaText ? ['--rules', input.personaText] : [])],
    prepare: (root) => prepareGrokSeatHome(root, input)
  };
}
